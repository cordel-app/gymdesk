import { Tx, db } from '../infra/db';
import { loadRequiredServices } from './activity-eligibility';
import { loadMemberProfessionalServiceGrants } from '../domain/memberProfessionalServices';
import { RECURRING_BOOKING_HORIZON_DAYS, bookingHorizonEndDate, expectsRenewedCredit, gymLocalDate, isWithinBookingHorizon, prebookingReleasable, prebookingStillDue } from '../domain/prebooking';
import { loadServiceBalanceViews, reserveForBooking } from './service-reservation';
import { sendNotification } from '../infra/notifications';
import { SYSTEM_ACTOR } from '../domain/auditActor';

/**
 * #3648 stage 1: the SQL half of a **Pre-booked** session (rule: `domain/prebooking.ts`).
 *
 * `markPrebookedIfExpected()` is what turns a staff slot booking that found no
 * available unit into a Pre-booked one, and `confirmPrebookings()` is the one
 * place a Pre-booked session becomes Booked: it reserves the unit the booking will
 * be consumed from (`reserveForBooking()`, #2605's one writer, so the grant and
 * its billing period are the reservation's) and moves the row from `pre_booked`
 * to `booked` (#4098) in the same transaction, earliest session first, so a renewed unit goes to the session that
 * comes first. Neither touches a balance.
 */

/**
 * Keep the just-inserted booking as Pre-booked when a renewing source is held — or,
 * with `anySource` (#4137, #4568: every recurring-slot path, past the booking
 * horizon), unconditionally: whatever the source of the member's balance, and even
 * when the occurrence names no required service (`confirmPrebookings()` books such
 * a row once its date enters the horizon, and it is never released as undue).
 */
export async function markPrebookedIfExpected(
  tx: Tx,
  gymId: string,
  memberId: number,
  bookingId: number,
  eventId: number,
  activityTypeId: number | null,
  chosenServiceId: number | null,
  anySource = false,
): Promise<boolean> {
  if (!anySource) {
    const required = await loadRequiredServices(tx, gymId, activityTypeId, eventId);
    if (required.length === 0) return false;
    const grants = await loadMemberProfessionalServiceGrants(gymId, memberId);
    if (!expectsRenewedCredit(grants, required.map((s) => s.id), chosenServiceId)) return false;
  }
  await tx.query(
    // Same transaction as the INSERT: the booker is the modifier too.
    // #4098: the explicit status; `prebooked_at` records when, as history.
    "UPDATE calendar_event_bookings SET status = 'pre_booked', prebooked_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = created_by WHERE id = ? AND gym_id = ?",
    [bookingId, gymId],
  );
  return true;
}

/** A confirmation pass never walks more than this many pre-bookings. */
export const PREBOOKING_CONFIRMATION_MAX_PER_RUN = 1000;

/**
 * #4521: one existing booking a settlement pass changed (confirmed or released), so the
 * Recurring Bookings run can count it as updated and not count the same occurrence again
 * when its booking pass sees it.
 */
export interface ChangedPrebooking {
  gym_id: string;
  member_id: number;
  calendar_event_id: number;
}
export type PrebookingChangeListener = (changed: ChangedPrebooking) => void;

export interface PrebookingConfirmation {
  checked: number;
  confirmed: number;
  still_prebooked: number;
}

/**
 * Confirm the Pre-booked sessions whose unit is now available. Scope: one member,
 * one gym, or (no scope) every gym — the nightly runs call it with none. Only an
 * occurrence that has not started and is still scheduled is considered, and since
 * #3895 stage 2 only one inside its gym's rolling booking horizon
 * (`isWithinBookingHorizon()`): a later one stays Pre-booked until its date enters it.
 */
export async function confirmPrebookings(
  scope: { gymId?: string; memberId?: number } = {},
  onChanged?: PrebookingChangeListener,
): Promise<PrebookingConfirmation> {
  const where: string[] = [
    "ceb.status = 'pre_booked'",
    "ce.status = 'scheduled'", 'ce.deleted_at IS NULL', 'ce.starts_at > UTC_TIMESTAMP()',
    // A coarse bound (no gym is more than a day off UTC); the exact gym-local
    // horizon is applied to each row below.
    `ce.starts_at < UTC_TIMESTAMP() + INTERVAL ${RECURRING_BOOKING_HORIZON_DAYS + 1} DAY`,
  ];
  const params: unknown[] = [];
  if (scope.gymId) { where.push('ceb.gym_id = ?'); params.push(scope.gymId); }
  if (scope.memberId != null) { where.push('ceb.member_id = ?'); params.push(scope.memberId); }
  const { rows: candidates } = await db.query(
    `SELECT ceb.id, ceb.gym_id, ceb.member_id, ceb.calendar_event_id, ceb.professional_service_id, ce.activity_type_id,
            ce.starts_at, g.timezone
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       JOIN gyms g ON g.id = ceb.gym_id
      WHERE ${where.join(' AND ')}
      ORDER BY ce.starts_at, ceb.id
      LIMIT ${PREBOOKING_CONFIRMATION_MAX_PER_RUN}`,
    params,
  );
  const now = new Date();
  const rows = (candidates as any[]).filter((r) => {
    const timezone = r.timezone ?? 'Europe/Madrid';
    return isWithinBookingHorizon(gymLocalDate(new Date(r.starts_at), timezone), bookingHorizonEndDate(timezone, now));
  });

  let confirmed = 0;
  for (const r of rows) {
    const done = await db.transaction(async (tx) => {
      const { rows: lock } = await tx.query(
        "SELECT id FROM calendar_event_bookings WHERE id = ? AND gym_id = ? AND status = 'pre_booked' FOR UPDATE",
        [r.id, r.gym_id],
      );
      if (lock.length === 0) return false;
      const outcome = await reserveForBooking(
        tx, r.gym_id, Number(r.member_id), Number(r.id), Number(r.calendar_event_id),
        r.activity_type_id == null ? null : Number(r.activity_type_id), r.professional_service_id == null ? null : Number(r.professional_service_id), SYSTEM_ACTOR,
      );
      if (outcome === 'no_available') return false;
      await tx.query(
        "UPDATE calendar_event_bookings SET status = 'booked', modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?",
        [SYSTEM_ACTOR, r.id, r.gym_id],
      );
      return true;
    });
    if (done) {
      confirmed += 1;
      onChanged?.({ gym_id: String(r.gym_id), member_id: Number(r.member_id), calendar_event_id: Number(r.calendar_event_id) });
    }
  }
  return { checked: rows.length, confirmed, still_prebooked: rows.length - confirmed };
}

export interface PrebookingRelease {
  checked: number;
  released: number;
}

/**
 * #3648 stage 2: release the Pre-booked sessions whose credit is no longer due
 * (`prebookingStillDue()`: the member no longer holds a renewing source of the
 * service — the plan ended, was paused after its billing failed terminally, or the
 * recurring Product line ended). Since #4137 only when `prebookingReleasable()`
 * also says so: the session has entered the booking horizon with no unit for it,
 * or the member holds no balance on the service at all. Each is cancelled through `cancelBooking()` with
 * `releasePrebooking` (re-checked under the row lock, stamps
 * `prebooking_released_at`, promotes the waiting list), so its place is freed and
 * nothing is spent — a Pre-booked row holds no reservation. Staff are told through
 * Home's *Pre-bookings released* task. A plan whose charge is pending or still being
 * retried keeps its grant, so its pre-bookings are kept.
 */
export async function releaseUnduePrebookings(
  scope: { gymId?: string; memberId?: number } = {},
  onChanged?: PrebookingChangeListener,
): Promise<PrebookingRelease> {
  const where: string[] = [
    "ceb.status = 'pre_booked'",
    "ce.status = 'scheduled'", 'ce.deleted_at IS NULL', 'ce.starts_at > UTC_TIMESTAMP()',
  ];
  const params: unknown[] = [];
  if (scope.gymId) { where.push('ceb.gym_id = ?'); params.push(scope.gymId); }
  if (scope.memberId != null) { where.push('ceb.member_id = ?'); params.push(scope.memberId); }
  const { rows } = await db.query(
    `SELECT ceb.id, ceb.gym_id, ceb.member_id, ceb.calendar_event_id, ceb.professional_service_id,
            ce.activity_type_id, COALESCE(at.name, ce.title) AS title, ce.starts_at, g.timezone
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       JOIN gyms g ON g.id = ceb.gym_id
      WHERE ${where.join(' AND ')}
      ORDER BY ceb.gym_id, ceb.member_id, ce.starts_at, ceb.id
      LIMIT ${PREBOOKING_CONFIRMATION_MAX_PER_RUN}`,
    params,
  );

  // One wallet read per member.
  const grantsByMember = new Map<string, Awaited<ReturnType<typeof loadMemberProfessionalServiceGrants>>>();
  const balancesByMember = new Map<string, Awaited<ReturnType<typeof loadServiceBalanceViews>>>();
  const now = new Date();
  let released = 0;
  for (const r of rows as any[]) {
    const key = `${r.gym_id}:${r.member_id}`;
    if (!grantsByMember.has(key)) {
      grantsByMember.set(key, await loadMemberProfessionalServiceGrants(r.gym_id, Number(r.member_id)));
    }
    const required = await loadRequiredServices(db, r.gym_id, r.activity_type_id == null ? null : Number(r.activity_type_id), Number(r.calendar_event_id));
    const serviceId = r.professional_service_id == null ? null : Number(r.professional_service_id);
    const stillDue = prebookingStillDue(grantsByMember.get(key)!, required.map((s) => s.id), serviceId);
    if (stillDue) continue;
    if (!balancesByMember.has(key)) {
      balancesByMember.set(key, await loadServiceBalanceViews(r.gym_id, Number(r.member_id)));
    }
    const balances = balancesByMember.get(key)!;
    const services = serviceId != null ? [serviceId] : required.map((s) => s.id);
    const remaining = services.reduce((sum, id) => sum + (balances.get(id)?.total ?? 0), 0);
    const timezone = r.timezone ?? 'Europe/Madrid';
    const insideHorizon = isWithinBookingHorizon(gymLocalDate(new Date(r.starts_at), timezone), bookingHorizonEndDate(timezone, now));
    if (!prebookingReleasable({ stillDue, insideHorizon, remaining })) continue;

    try {
      const { cancelBooking } = await import('./bookings');
      const result = await cancelBooking(r.gym_id, Number(r.id), null, {
        actor: SYSTEM_ACTOR, spendLateCancel: false, releasePrebooking: true,
      });
      released += 1;
      onChanged?.({ gym_id: String(r.gym_id), member_id: Number(r.member_id), calendar_event_id: Number(r.calendar_event_id) });
      // The freed place promoted someone off the waiting list: tell them, as the staff removal does.
      if (result.promotedMemberId) {
        sendNotification(r.gym_id, Number(result.promotedMemberId), 'promoted_from_waitlist', 'session',
          Number(r.calendar_event_id), { title: r.title, starts_at: r.starts_at });
      }
    } catch (err: any) {
      // Confirmed or cancelled by someone else in between: nothing to release.
      if (err?.code === 'not_prebooked' || err?.status === 400 || err?.status === 404) continue;
      throw err;
    }
  }
  return { checked: rows.length, released };
}

/**
 * #3648 stage 2: the one pass both nightly runs make over Pre-booked sessions —
 * confirm those whose unit is now available first (a one-off unit still books
 * them), then release those whose credit is no longer due.
 */
export async function settlePrebookings(
  scope: { gymId?: string; memberId?: number } = {},
  onChanged?: PrebookingChangeListener,
): Promise<PrebookingConfirmation & { released: number }> {
  // #4098: a row an API still running #3648 wrote between migration 553 and the
  // deploy (`booked` + `prebooked_at`, no reservation) takes the explicit status.
  // Idempotent; matches nothing once every writer is the new one.
  await db.query(
    `UPDATE calendar_event_bookings ceb
        SET ceb.status = 'pre_booked', ceb.modified_at = UTC_TIMESTAMP(), ceb.modified_by = ?
      WHERE ceb.status = 'booked' AND ceb.prebooked_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM professional_service_reservations r WHERE r.calendar_event_booking_id = ceb.id)`,
    [SYSTEM_ACTOR],
  );
  const confirmation = await confirmPrebookings(scope, onChanged);
  const release = await releaseUnduePrebookings(scope, onChanged);
  return { ...confirmation, released: release.released, still_prebooked: Math.max(0, confirmation.still_prebooked - release.released) };
}
