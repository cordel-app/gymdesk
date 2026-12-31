import { Tx } from '../infra/db';
import { loadRequiredServices } from './activity-eligibility';
import { loadMemberProfessionalServiceGrants } from '../domain/memberProfessionalServices';
import { ConsumptionReason, chooseSpendGrant } from '../domain/serviceConsumption';
import { familyWalletOf, inList, lockWallet, MEMBER_FAMILY_SQL } from './family-wallet';
import { sharesFamilyUnit } from '../domain/serviceSharingType';

/**
 * #1189 stage 3: the SQL half of the Professional Service consumption ledger.
 * `domain/serviceConsumption.ts` decides when a session is spent and which
 * grant pays; this file reads the booking, writes the ledger row and, for a
 * purchased package, moves its live counter in the same transaction.
 */

export interface SpendResult {
  spent: boolean;
  /** Why nothing was spent: already spent for this booking, or no required service / no balance. */
  skipped?: 'already_spent' | 'not_applicable' | 'no_balance';
}

/**
 * Spend one session for a booking, at most once. Idempotent per booking
 * (`psc_one_per_booking`): a second call — a corrected attendance roll, a
 * cancel after an attendance mark — is a no-op that keeps the first reason.
 */
export async function spendSessionForBooking(
  tx: Tx,
  gymId: string,
  bookingId: number,
  reason: ConsumptionReason,
  actor: string | null,
): Promise<SpendResult> {
  const { rows: existing } = await tx.query(
    'SELECT id FROM professional_service_consumptions WHERE calendar_event_booking_id = ? FOR UPDATE',
    [bookingId],
  );
  if (existing.length > 0) return { spent: false, skipped: 'already_spent' };

  const { rows: bRows } = await tx.query(
    `SELECT ceb.member_id, ceb.status, ceb.calendar_event_id, ce.activity_type_id, ceb.professional_service_id AS chosen_service_id, ceb.negative_balance_ok,
            ceb.booking_group_id, ceb.booked_by_member_id, ps.booking_type, ps.sharing_type
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       LEFT JOIN professional_services ps ON ps.id = ceb.professional_service_id
      WHERE ceb.id = ? AND ceb.gym_id = ?`,
    [bookingId, gymId],
  );
  if (bRows.length === 0) return { spent: false, skipped: 'not_applicable' };
  // #4877: a Trial Guest has no wallet.
  if (bRows[0].member_id == null) return { spent: false, skipped: 'not_applicable' };
  // #4098: a Pre-booked session holds no unit and never consumes one.
  if (bRows[0].status === 'pre_booked') return { spent: false, skipped: 'not_applicable' };
  const { calendar_event_id: eventId, activity_type_id: activityTypeId } = bRows[0];
  // #1984 stage 2b-2: a Duo booking spends one session per group, charged to the
  // member who made the booking, whichever participant's row triggers the spend.
  const groupId: string | null = bRows[0].booking_group_id ?? null;
  // #2902: a Family Only booking (#2813: one individual row per attending family
  // member, no group, the initiator in `booked_by_member_id`) spends one unit for
  // the occurrence too — charged to the initiator, whichever row triggers it.
  // #4493 stage 2: only while the service's Sharing Type is `family`
  // (`sharesFamilyUnit()`); an `individual` service spends one per participant,
  // each charged to its own row. The family's rows are the occurrence's rows of
  // the service booked by any member of the family — a recurring-slot booking
  // (no initiator) shares the family's unit as a Members App family booking does.
  const familyBooking = !groupId && bRows[0].chosen_service_id != null && sharesFamilyUnit(bRows[0]);
  const memberId = (groupId || familyBooking) && bRows[0].booked_by_member_id != null
    ? Number(bRows[0].booked_by_member_id)
    : bRows[0].member_id;
  if (groupId) {
    const { rows: groupSpent } = await tx.query(
      `SELECT psc.id FROM professional_service_consumptions psc
         JOIN calendar_event_bookings g ON g.id = psc.calendar_event_booking_id
        WHERE g.gym_id = ? AND g.booking_group_id = ? FOR UPDATE`,
      [gymId, groupId],
    );
    if (groupSpent.length > 0) return { spent: false, skipped: 'already_spent' };
  }

  const required = await loadRequiredServices(tx, gymId, activityTypeId, eventId);
  if (required.length === 0) return { spent: false, skipped: 'not_applicable' };

  // #2670 stage 2: one wallet per family, so two family members' spends are serialised.
  const wallet = await familyWalletOf(tx, gymId, memberId);
  await lockWallet(tx, gymId, wallet, memberId);
  const family = { serviceId: Number(bRows[0].chosen_service_id), bookedBy: Number(memberId), memberIds: wallet.memberIds };
  // Checked under the wallet lock, so two rows of one family booking spent at once
  // (a bulk attendance roll, the event-start pass) cannot both spend.
  if (familyBooking) {
    const { rows: familySpent } = await tx.query(
      `SELECT psc.id FROM professional_service_consumptions psc
         JOIN calendar_event_bookings f ON f.id = psc.calendar_event_booking_id
        WHERE f.gym_id = ? AND f.calendar_event_id = ? AND f.professional_service_id = ?
          AND ${familyRowsSql('f', family.memberIds)} AND f.booking_group_id IS NULL AND psc.returned_at IS NULL FOR UPDATE`,
      [gymId, eventId, family.serviceId, family.bookedBy, ...family.memberIds],
    );
    if (familySpent.length > 0) return { spent: false, skipped: 'already_spent' };
  }
  const grants = await loadMemberProfessionalServiceGrants(gymId, memberId);
  // #1985: the service the member chose at booking goes first; if its balance
  // has since run out the default order applies rather than losing the spend.
  const chosenId = bRows[0].chosen_service_id == null ? null : Number(bRows[0].chosen_service_id);
  const grant =
    (chosenId != null && required.some((s) => s.id === chosenId) ? chooseSpendGrant(grants, [chosenId]) : null) ??
    chooseSpendGrant(grants, required.map((s) => s.id));
  if (!grant) {
    // #1986: staff booked this Member knowing there was no balance and accepted
    // that it goes negative. The session is spent from the chosen service as a
    // debt on the manual-adjustment grant (reference 0), which the wallet reads
    // as a negative balance until a purchase or correction pays it off.
    const debtServiceId = Number(bRows[0].negative_balance_ok) === 1 && chosenId != null
      && required.some((s) => s.id === chosenId) ? chosenId : null;
    if (debtServiceId == null) return { spent: false, skipped: 'no_balance' };
    await tx.query(
      `INSERT INTO professional_service_consumptions
         (gym_id, member_id, family_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
          source_kind, source_reference_id, product_id, reason, created_by)
       VALUES (?, ?, ${MEMBER_FAMILY_SQL}, ?, ?, ?, 'manual_adjustment', 0, 0, ?, ?)`,
      [gymId, memberId, memberId, gymId, bookingId, eventId, debtServiceId, reason, actor],
    );
    await settleBookingReservation(tx, gymId, bookingId);
    if (familyBooking) await settleFamilyReservations(tx, gymId, eventId, family);
    return { spent: true };
  }

  // #2670 stage 2: the grant may be another family member's; the row names its holder
  // (so the grant and its spends move together) and the family, and the booking it
  // references names the member who booked.
  const holder = grant.kind !== 'manual_adjustment' && grant.holder_member_id != null ? grant.holder_member_id : memberId;
  await tx.query(
    `INSERT INTO professional_service_consumptions
       (gym_id, member_id, family_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
        source_kind, source_reference_id, product_id, reason, created_by)
     VALUES (?, ?, ${MEMBER_FAMILY_SQL}, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, holder, memberId, gymId, bookingId, eventId, grant.professional_service_id,
      grant.kind, grant.reference_id, grant.product_id, reason, actor],
  );

  if (grant.kind === 'class_package') {
    await tx.query(
      "UPDATE user_class_packages SET sessions_remaining = sessions_remaining - 1, status = IF(sessions_remaining - 1 = 0, 'consumed', status), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?",
      [actor, grant.reference_id, gymId],
    );
    await tx.query(
      'INSERT INTO class_package_transactions (gym_id, user_class_package_id, booking_id, calendar_event_booking_id, amount, reason, created_by) VALUES (?, ?, NULL, ?, -1, ?, ?)',
      [gymId, grant.reference_id, bookingId, `Session spent (${reason})`, actor],
    );
  }
  await settleBookingReservation(tx, gymId, bookingId);
  if (familyBooking) await settleFamilyReservations(tx, gymId, eventId, family);
  return { spent: true };
}

/**
 * #2851: the spend is the unit the booking's reservation held (#2605), so the
 * reservation becomes `consumed` in the spend's own transaction rather than
 * waiting for the event-start pass. Written here, not through
 * `service-reservation.ts`, which imports this module.
 */
async function settleBookingReservation(tx: Tx, gymId: string, bookingId: number): Promise<void> {
  await tx.query(
    "UPDATE professional_service_reservations SET status = 'consumed', consumed_at = UTC_TIMESTAMP() WHERE gym_id = ? AND calendar_event_booking_id = ? AND status = 'reserved'",
    [gymId, bookingId],
  );
}

/**
 * #4493 stage 2: the bookings of one family's shared unit — booked by the payer
 * (#2902's family booking) or held by any member of the payer's family (a
 * recurring-slot booking, which names no initiator). Binds the payer, then the
 * family's member ids.
 */
function familyRowsSql(alias: string, memberIds: readonly number[]): string {
  return `(${alias}.booked_by_member_id = ? OR ${alias}.member_id IN ${inList(memberIds)})`;
}

/**
 * #2902: a Family Only booking holds one reservation, on whichever of its rows
 * booked first; the unit it held is spent once, from whichever row triggers the
 * spend, so the family's reservation is consumed with it. #4493 stage 2: each
 * family member's recurring-slot booking holds a reservation row of its own on
 * the family's one unit (`reserveForBooking()`); all are consumed here.
 */
async function settleFamilyReservations(
  tx: Tx, gymId: string, eventId: number, family: { serviceId: number; bookedBy: number; memberIds: number[] },
): Promise<void> {
  await tx.query(
    `UPDATE professional_service_reservations r
       JOIN calendar_event_bookings f ON f.id = r.calendar_event_booking_id
        SET r.status = 'consumed', r.consumed_at = UTC_TIMESTAMP()
      WHERE r.gym_id = ? AND r.status = 'reserved' AND f.calendar_event_id = ? AND f.professional_service_id = ?
        AND ${familyRowsSql('f', family.memberIds)} AND f.booking_group_id IS NULL`,
    [gymId, eventId, family.serviceId, family.bookedBy, ...family.memberIds],
  );
}

/**
 * Return the session a booking spent — the staff's explicit "return class"
 * choice. The ledger row stays (stamped `returned_at`) as the record, and a
 * purchased package gets its credit back. A no-op when nothing was spent or it
 * was already returned.
 */
export async function returnSessionForBooking(
  tx: Tx,
  gymId: string,
  bookingId: number,
  actor: string | null,
): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT id, source_kind, source_reference_id FROM professional_service_consumptions
      WHERE calendar_event_booking_id = ? AND gym_id = ? AND returned_at IS NULL FOR UPDATE`,
    [bookingId, gymId],
  );
  if (rows.length === 0) return false;
  await tx.query(
    'UPDATE professional_service_consumptions SET returned_at = UTC_TIMESTAMP(), returned_by = ? WHERE id = ?',
    [actor, rows[0].id],
  );
  if (rows[0].source_kind === 'class_package') {
    await tx.query(
      "UPDATE user_class_packages SET sessions_remaining = sessions_remaining + 1, status = IF(status = 'consumed', 'active', status), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?",
      [actor, rows[0].source_reference_id, gymId],
    );
    await tx.query(
      'INSERT INTO class_package_transactions (gym_id, user_class_package_id, booking_id, calendar_event_booking_id, amount, reason, created_by) VALUES (?, ?, NULL, ?, 1, ?, ?)',
      [gymId, rows[0].source_reference_id, bookingId, 'Session returned', actor],
    );
  }
  return true;
}
