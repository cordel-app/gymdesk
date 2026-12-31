import { Tx, db } from '../infra/db';
import { spendSessionForBooking } from './service-consumption';
import { loadRequiredServices } from './activity-eligibility';
import { loadMemberProfessionalServiceGrants, resolveMemberProfessionalServices, walletLedgerParams, walletLedgerScope } from '../domain/memberProfessionalServices';
import { familyWalletOf, inList, lockWallet, MEMBER_FAMILY_SQL } from './family-wallet';
import { chooseSpendGrant } from '../domain/serviceConsumption';
import { availableGrants, liveReservationSql, serviceBalanceViews, ServiceBalanceView } from '../domain/serviceReservation';
import { familySharedUnitSql, sharesFamilyUnit } from '../domain/serviceSharingType';

/**
 * #2605 stage 1: the SQL half of the Professional Service reservation.
 * A booked row holds one unit against the grant it will later be consumed
 * from; the wallet's remaining balance is untouched, only what is available.
 */

/**
 * #4493 stage 2: what one reservation row counts as. The family members booked
 * on one occurrence of a service whose Sharing Type is `family` share **one**
 * unit (`sharesFamilyUnit()`), so their rows — one per member's recurring-slot
 * booking — collapse to one key; every other row is its own unit. The query
 * joins `professional_services ps` on the reservation's service.
 */
const RESERVED_UNIT_SQL = `IF(${familySharedUnitSql('ps')} AND r.family_id IS NOT NULL,
  CONCAT('f', r.calendar_event_id, ':', r.professional_service_id, ':', r.family_id), CONCAT('r', r.id))`;

/** #2670 stage 2: the units the member's Family wallet holds for future bookings, per grant. */
export async function loadReservedTotals(tx: Tx, gymId: string, memberId: number) {
  const wallet = await familyWalletOf(tx, gymId, memberId);
  const { rows } = await tx.query(
    `SELECT r.source_kind, r.source_reference_id,
            IF(r.source_kind = 'manual_adjustment', NULL, r.member_id) AS member_id, COUNT(DISTINCT ${RESERVED_UNIT_SQL}) AS reserved
       FROM professional_service_reservations r
       LEFT JOIN professional_services ps ON ps.id = r.professional_service_id
      WHERE r.gym_id = ? AND ${liveReservationSql('r')} AND ${walletLedgerScope('r', wallet.familyId, inList(wallet.memberIds))}
      GROUP BY r.source_kind, r.source_reference_id, IF(r.source_kind = 'manual_adjustment', NULL, r.member_id)`,
    [gymId, ...walletLedgerParams(wallet.familyId, wallet.memberIds)],
  );
  return rows.map((r: any) => ({
    source_kind: r.source_kind, source_reference_id: Number(r.source_reference_id),
    member_id: r.member_id == null ? null : Number(r.member_id), reserved: Number(r.reserved),
  }));
}

/** #2605 stage 3: the `reserved` rows counted per Professional Service — #2670 stage 2: the Family wallet's. */
export async function loadBookedByService(q: Pick<Tx, 'query'>, gymId: string, memberId: number) {
  const wallet = await familyWalletOf(q, gymId, memberId);
  const { rows } = await q.query(
    `SELECT r.professional_service_id, COUNT(DISTINCT ${RESERVED_UNIT_SQL}) AS booked
       FROM professional_service_reservations r
       LEFT JOIN professional_services ps ON ps.id = r.professional_service_id
      WHERE r.gym_id = ? AND ${liveReservationSql('r')} AND ${walletLedgerScope('r', wallet.familyId, inList(wallet.memberIds))}
      GROUP BY r.professional_service_id`,
    [gymId, ...walletLedgerParams(wallet.familyId, wallet.memberIds)],
  );
  return rows.map((r: any) => ({ professional_service_id: Number(r.professional_service_id), booked: Number(r.booked) }));
}

/**
 * #2605 stage 3: total / booked / available per service, for every reader that
 * shows a balance (the staff wallet, the member's own list, the booking sheet).
 * `total` is `resolveMemberProfessionalServices()`'s balance — the booking
 * gate's own — so the three cannot disagree, and `booked` is the reservations.
 */
export async function loadServiceBalanceViews(gymId: string, memberId: number): Promise<Map<number, ServiceBalanceView>> {
  const [balances, booked] = await Promise.all([
    resolveMemberProfessionalServices(gymId, memberId),
    loadBookedByService(db, gymId, memberId),
  ]);
  return serviceBalanceViews(balances, booked);
}

/**
 * Reserve one unit for a booked row. Returns `no_available` when the member has
 * entitlement but all of it is already booked; `not_applicable` when the
 * occurrence requires no service. Serialised per member by the member row lock.
 */
export async function reserveForBooking(
  tx: Tx,
  gymId: string,
  memberId: number,
  bookingId: number,
  eventId: number,
  activityTypeId: number | null,
  chosenServiceId: number | null,
  actor: string | null,
): Promise<'reserved' | 'not_applicable' | 'no_available'> {
  const required = await loadRequiredServices(tx, gymId, activityTypeId, eventId);
  if (required.length === 0) return 'not_applicable';
  // #2670 stage 2: the family shares one wallet, so reservations are serialised per family.
  const wallet = await familyWalletOf(tx, gymId, memberId);
  await lockWallet(tx, gymId, wallet, memberId);
  // #4493 stage 2: another family member already holds this occurrence's unit of a
  // service the family shares — this booking holds the same unit, not a second one.
  if (chosenServiceId != null && required.some((s) => s.id === chosenServiceId)
      && await shareFamilyReservation(tx, gymId, wallet.memberIds, memberId, bookingId, eventId, chosenServiceId, actor)) {
    return 'reserved';
  }
  const grants = availableGrants(
    await loadMemberProfessionalServiceGrants(gymId, memberId),
    await loadReservedTotals(tx, gymId, memberId),
  );
  const ids = required.map((s) => s.id);
  const grant =
    (chosenServiceId != null && ids.includes(chosenServiceId) ? chooseSpendGrant(grants, [chosenServiceId]) : null) ??
    chooseSpendGrant(grants, ids);
  if (!grant) return 'no_available';
  // #2670 stage 2: the unit is held against the grant's holder (who may be another member
  // of the family); the booking names the member who booked.
  const holder = grant.kind !== 'manual_adjustment' && grant.holder_member_id != null ? grant.holder_member_id : memberId;
  await tx.query(
    `INSERT IGNORE INTO professional_service_reservations
       (gym_id, member_id, family_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
        source_kind, source_reference_id, created_by)
     VALUES (?, ?, ${MEMBER_FAMILY_SQL}, ?, ?, ?, ?, ?, ?)`,
    [gymId, holder, memberId, gymId, bookingId, eventId, grant.professional_service_id, grant.kind, grant.reference_id, actor],
  );
  return 'reserved';
}

/**
 * #4493 stage 2: when the chosen service shares one unit per family
 * (`sharesFamilyUnit()`) and a live reservation of another family member's
 * booking holds it on this occurrence, write this booking's row on that same
 * grant and holder: the readers count the family's rows as one unit
 * (`RESERVED_UNIT_SQL`), and each booking keeping a row of its own means a
 * member cancelling leaves the others' unit held. `false` when there is none to
 * share — the caller then reserves a unit of its own.
 */
async function shareFamilyReservation(
  tx: Tx, gymId: string, familyMemberIds: number[], memberId: number, bookingId: number, eventId: number,
  serviceId: number, actor: string | null,
): Promise<boolean> {
  if (familyMemberIds.length < 2) return false;
  const { rows: svc } = await tx.query('SELECT booking_type, sharing_type FROM professional_services WHERE id = ?', [serviceId]);
  if (svc.length === 0 || !sharesFamilyUnit(svc[0])) return false;
  const others = familyMemberIds.filter((id) => id !== memberId);
  const { rows } = await tx.query(
    `SELECT r.member_id, r.source_kind, r.source_reference_id
       FROM professional_service_reservations r
       JOIN calendar_event_bookings f ON f.id = r.calendar_event_booking_id
      WHERE r.gym_id = ? AND r.calendar_event_id = ? AND r.professional_service_id = ? AND f.booking_group_id IS NULL
        AND f.member_id IN ${inList(others)} AND ${liveReservationSql('r')}
      ORDER BY r.id LIMIT 1`,
    [gymId, eventId, serviceId, ...others],
  );
  if (rows.length === 0) return false;
  await tx.query(
    `INSERT IGNORE INTO professional_service_reservations
       (gym_id, member_id, family_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
        source_kind, source_reference_id, created_by)
     VALUES (?, ?, ${MEMBER_FAMILY_SQL}, ?, ?, ?, ?, ?, ?)`,
    [gymId, Number(rows[0].member_id), memberId, gymId, bookingId, eventId, serviceId,
      rows[0].source_kind, Number(rows[0].source_reference_id), actor],
  );
  return true;
}

/** Release a booking's reservation, once (guarded by status). */
export async function releaseReservation(tx: Tx, gymId: string, bookingId: number): Promise<boolean> {
  const { rowCount } = await tx.query(
    "UPDATE professional_service_reservations SET status = 'released', released_at = UTC_TIMESTAMP() WHERE gym_id = ? AND calendar_event_booking_id = ? AND status = 'reserved'",
    [gymId, bookingId],
  );
  return rowCount > 0;
}

/** A spend happened for this booking: the reservation is now the consumption. */
export async function markReservationConsumed(tx: Tx, gymId: string, bookingId: number): Promise<void> {
  await tx.query(
    "UPDATE professional_service_reservations SET status = 'consumed', consumed_at = UTC_TIMESTAMP() WHERE gym_id = ? AND calendar_event_booking_id = ? AND status = 'reserved'",
    [gymId, bookingId],
  );
}

/** Release every reservation of an occurrence (event cancelled). */
export async function releaseEventReservations(tx: Tx, gymId: string, eventId: number): Promise<number> {
  const { rowCount } = await tx.query(
    "UPDATE professional_service_reservations SET status = 'released', released_at = UTC_TIMESTAMP() WHERE gym_id = ? AND calendar_event_id = ? AND status = 'reserved'",
    [gymId, eventId],
  );
  return rowCount;
}

/**
 * A booking was cancelled: if the cancel spent a session (late cancellation)
 * the reservation is the consumption, otherwise it is released. Never both.
 */
export async function settleReservationOnCancel(tx: Tx, gymId: string, bookingId: number): Promise<void> {
  const { rows } = await tx.query(
    'SELECT id FROM professional_service_consumptions WHERE gym_id = ? AND calendar_event_booking_id = ? AND returned_at IS NULL',
    [gymId, bookingId],
  );
  if (rows.length > 0) await markReservationConsumed(tx, gymId, bookingId);
  else await releaseReservation(tx, gymId, bookingId);
}

/**
 * #4529: the conversion reads its candidates in batches of this size, walking
 * `(starts_at, reservation id)` forward, so a reservation left `reserved`
 * because its member has no balance never holds a place a later one needs.
 */
export const EVENT_START_CONVERSION_BATCH_SIZE = 500;
/** #4529: at most this many reservations are evaluated per pass; the next pass (15 minutes) starts over. */
export const EVENT_START_CONVERSION_MAX_PER_RUN = 5000;

/**
 * #4529: what became of one evaluated reservation.
 *  - `consumed`: the spend was made (or a spend already existed) and the reservation is now `consumed`;
 *  - `released`: the occurrence no longer requires any Professional Service, so the unit is given back;
 *  - `no_balance`: the member has nothing to spend — the reservation is left exactly as it was;
 *  - `already_settled`: another row of the same pass (a family's shared unit) or an overlapping pass
 *    settled it first — nothing to do;
 *  - `failed`: the conversion threw; its transaction rolled back.
 */
export type ReservationConversionOutcome = 'consumed' | 'released' | 'no_balance' | 'already_settled' | 'failed';

export interface ReservationConversionRow {
  reservation_id: number;
  gym_id: string;
  gym_name: string | null;
  booking_id: number;
  member_id: number;
  member_name: string | null;
  calendar_event_id: number;
  event_title: string | null;
  starts_at: string;
  professional_service_id: number;
  professional_service_name: string | null;
  outcome: ReservationConversionOutcome;
  error: string | null;
}

export interface EventStartConversion {
  rows: ReservationConversionRow[];
  /** The pass stopped at `EVENT_START_CONVERSION_MAX_PER_RUN`; the next one picks up the rest. */
  capped: boolean;
}

/** #4529: the standard outcome a conversion outcome counts as (`updated` = the reservation's state changed). */
export function conversionMetricOutcome(o: ReservationConversionOutcome): 'updated' | 'skipped' | 'failed' {
  if (o === 'consumed' || o === 'released') return 'updated';
  if (o === 'failed') return 'failed';
  return 'skipped';
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
const DRY_RUN = Symbol('dry-run');

/**
 * #2604 / #4529: at event start the reservation becomes the consumption. Walks every
 * `reserved` row of a booked booking on a scheduled occurrence that has started
 * (optionally of one gym) and spends it through `spendSessionForBooking()` — the one
 * writer, idempotent per booking — then marks the reservation `consumed`.
 *
 * Each reservation is its own transaction, opened by re-reading its row `FOR UPDATE`:
 * a reservation another pass (or another row of the same family unit) settled first is
 * `already_settled` and left alone, so overlapping passes never spend one booking twice,
 * and a reservation whose conversion throws is `failed` without costing the others.
 *
 * A member with no balance to spend (`no_balance`) is **left as it is** (#4529): nothing
 * is spent, released or changed, and a later pass converts it once the balance exists.
 * An occurrence that no longer requires any service releases its reservation, as before.
 *
 * `dryRun` (Sandbox) runs each conversion and rolls it back, so the outcome reported is
 * the one a real pass would reach and nothing is written. A cancelled event or an
 * in-time cancellation already released its row, so it is never a candidate.
 */
export async function convertStartedReservations(
  opts: { gymId?: string | null; dryRun?: boolean } = {},
): Promise<EventStartConversion> {
  const gymId = opts.gymId ?? null;
  const out: EventStartConversion = { rows: [], capped: false };
  let after: { startsAt: Date | string; id: number } | null = null;
  for (;;) {
    const room = EVENT_START_CONVERSION_MAX_PER_RUN - out.rows.length;
    if (room <= 0) { out.capped = true; break; }
    const limit = Math.min(EVENT_START_CONVERSION_BATCH_SIZE, room);
    const params: unknown[] = [];
    if (gymId) params.push(gymId);
    if (after) params.push(after.startsAt, after.startsAt, after.id);
    const { rows } = await db.query(
      `SELECT r.id AS reservation_id, r.gym_id, g.name AS gym_name, r.calendar_event_booking_id AS booking_id,
              ceb.member_id, m.name AS member_name, ce.id AS calendar_event_id, ce.title AS event_title,
              ce.starts_at, r.professional_service_id, ps.name AS professional_service_name
         FROM professional_service_reservations r
         JOIN calendar_event_bookings ceb ON ceb.id = r.calendar_event_booking_id
         JOIN calendar_events ce ON ce.id = r.calendar_event_id
         JOIN gyms g ON g.id = r.gym_id
         LEFT JOIN members m ON m.id = ceb.member_id
         LEFT JOIN professional_services ps ON ps.id = r.professional_service_id
        WHERE r.status = 'reserved'
          AND ceb.status = 'booked'
          AND ce.status = 'scheduled'
          AND ce.deleted_at IS NULL
          AND ce.starts_at <= UTC_TIMESTAMP()
          ${gymId ? 'AND r.gym_id = ?' : ''}
          ${after ? 'AND (ce.starts_at > ? OR (ce.starts_at = ? AND r.id > ?))' : ''}
        ORDER BY ce.starts_at, r.id
        LIMIT ${limit}`,
      params,
    );
    for (const c of rows as any[]) {
      out.rows.push(await convertOne(c, opts.dryRun === true));
    }
    if (rows.length < limit) break;
    const last = rows[rows.length - 1] as any;
    after = { startsAt: last.starts_at, id: Number(last.reservation_id) };
  }
  return out;
}

/** One reservation, in its own transaction (rolled back in a dry run). */
async function convertOne(c: any, dryRun: boolean): Promise<ReservationConversionRow> {
  const row: ReservationConversionRow = {
    reservation_id: Number(c.reservation_id),
    gym_id: c.gym_id,
    gym_name: c.gym_name ?? null,
    booking_id: Number(c.booking_id),
    member_id: Number(c.member_id),
    member_name: c.member_name ?? null,
    calendar_event_id: Number(c.calendar_event_id),
    event_title: c.event_title ?? null,
    starts_at: iso(c.starts_at),
    professional_service_id: Number(c.professional_service_id),
    professional_service_name: c.professional_service_name ?? null,
    outcome: 'failed',
    error: null,
  };
  try {
    await db.transaction(async (tx: Tx) => {
      const { rows: locked } = await tx.query(
        'SELECT status FROM professional_service_reservations WHERE id = ? FOR UPDATE', [row.reservation_id]);
      if (locked.length === 0 || locked[0].status !== 'reserved') {
        row.outcome = 'already_settled';
      } else {
        const res = await spendSessionForBooking(tx, row.gym_id, row.booking_id, 'event_start', 'System');
        if (res.spent || res.skipped === 'already_spent') {
          await markReservationConsumed(tx, row.gym_id, row.booking_id);
          row.outcome = 'consumed';
        } else if (res.skipped === 'no_balance') {
          row.outcome = 'no_balance';
        } else {
          await releaseReservation(tx, row.gym_id, row.booking_id);
          row.outcome = 'released';
        }
      }
      if (dryRun) throw DRY_RUN;
    });
  } catch (err) {
    if (err !== DRY_RUN) {
      row.outcome = 'failed';
      row.error = (err as Error).message;
    }
  }
  return row;
}

export interface ReservationBackfill {
  cutoff: string | null;
  candidates: number;
  reserved: number;
  no_available: number;
  not_applicable: number;
}

/**
 * #2605 stage 3: give the future bookings made before the reservation model a
 * reservation, once. A candidate is a `booked` row on a future, scheduled,
 * non-deleted occurrence that holds no reservation row and was booked before
 * the first reservation ever written (the moment stage 1 went live); a row
 * booked after it holds none on purpose — a staff override, an accepted
 * negative balance or a Duo partner — and is left alone, as is a partner row
 * (`booked_by_member_id` another member). Reserving goes through
 * `reserveForBooking()`, so a member whose remaining balance is already fully
 * booked gets no reservation for the rest (reported as `no_available`), and an
 * occurrence that requires no service none (`not_applicable`). Repeatable:
 * `psr_one_per_booking` and the candidate predicate make a second run a no-op.
 */
export async function backfillReservations(opts: { execute: boolean; before?: string | null; log?: (line: string) => void } = { execute: false }): Promise<ReservationBackfill> {
  const log = opts.log ?? (() => {});
  let cutoff = opts.before ?? null;
  if (!cutoff) {
    const { rows } = await db.query('SELECT MIN(created_at) AS first FROM professional_service_reservations');
    const first = rows[0]?.first;
    cutoff = first ? (first instanceof Date ? first.toISOString() : String(first)) : null;
  }
  const { rows } = await db.query(
    `SELECT ceb.id AS booking_id, ceb.gym_id, ceb.member_id, ceb.professional_service_id,
            ce.id AS event_id, ce.activity_type_id
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ceb.status = 'booked' AND ceb.member_id IS NOT NULL
        AND ce.status = 'scheduled' AND ce.deleted_at IS NULL
        AND ce.starts_at > UTC_TIMESTAMP()
        AND (ceb.booked_by_member_id IS NULL OR ceb.booked_by_member_id = ceb.member_id)
        AND NOT EXISTS (SELECT 1 FROM professional_service_reservations r WHERE r.calendar_event_booking_id = ceb.id)
        ${cutoff ? 'AND ceb.booked_at < ?' : ''}
      ORDER BY ce.starts_at, ceb.id`,
    cutoff ? [new Date(cutoff)] : [],
  );
  const out: ReservationBackfill = { cutoff, candidates: rows.length, reserved: 0, no_available: 0, not_applicable: 0 };
  const ROLLBACK = Symbol('dry-run');
  for (const r of rows as any[]) {
    if (r.activity_type_id == null) { out.not_applicable++; continue; }
    try {
      await db.transaction(async (tx: Tx) => {
        const outcome = await reserveForBooking(
          tx, r.gym_id, Number(r.member_id), Number(r.booking_id), Number(r.event_id), Number(r.activity_type_id),
          r.professional_service_id == null ? null : Number(r.professional_service_id), 'System',
        );
        if (outcome === 'reserved') out.reserved++;
        else if (outcome === 'no_available') out.no_available++;
        else out.not_applicable++;
        log(`${opts.execute ? outcome : `would ${outcome}`} booking #${r.booking_id} (member ${r.member_id}, event ${r.event_id})`);
        if (!opts.execute) throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) throw err;
    }
  }
  return out;
}
