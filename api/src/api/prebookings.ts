import { Tx, db } from '../infra/db';
import { loadRequiredServices } from './activity-eligibility';
import { loadMemberProfessionalServiceGrants } from '../domain/memberProfessionalServices';
import { expectsRenewedCredit } from '../domain/prebooking';
import { reserveForBooking } from './service-reservation';
import { SYSTEM_ACTOR } from '../domain/auditActor';

/**
 * #3648 stage 1: the SQL half of a **Pre-booked** session (rule: `domain/prebooking.ts`).
 *
 * `markPrebookedIfExpected()` is what turns a staff slot booking that found no
 * available unit into a Pre-booked one, and `confirmPrebookings()` is the one
 * place a Pre-booked session becomes Booked: it reserves the unit the booking will
 * be consumed from (`reserveForBooking()`, #2605's one writer, so the grant and
 * its billing period are the reservation's) and clears `prebooked_at` in the same
 * transaction, earliest session first, so a renewed unit goes to the session that
 * comes first. Neither touches a balance.
 */

/** Keep the just-inserted booking as Pre-booked when a renewing source is held. */
export async function markPrebookedIfExpected(
  tx: Tx,
  gymId: string,
  memberId: number,
  bookingId: number,
  eventId: number,
  activityTypeId: number,
  chosenServiceId: number | null,
): Promise<boolean> {
  const required = await loadRequiredServices(tx, gymId, activityTypeId, eventId);
  if (required.length === 0) return false;
  const grants = await loadMemberProfessionalServiceGrants(gymId, memberId);
  if (!expectsRenewedCredit(grants, required.map((s) => s.id), chosenServiceId)) return false;
  await tx.query(
    // Same transaction as the INSERT: the booker is the modifier too.
    'UPDATE calendar_event_bookings SET prebooked_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = created_by WHERE id = ? AND gym_id = ?',
    [bookingId, gymId],
  );
  return true;
}

/** A confirmation pass never walks more than this many pre-bookings. */
export const PREBOOKING_CONFIRMATION_MAX_PER_RUN = 1000;

export interface PrebookingConfirmation {
  checked: number;
  confirmed: number;
  still_prebooked: number;
}

/**
 * Confirm the Pre-booked sessions whose unit is now available. Scope: one member,
 * one gym, or (no scope) every gym — the nightly runs call it with none. Only an
 * occurrence that has not started and is still scheduled is considered.
 */
export async function confirmPrebookings(
  scope: { gymId?: string; memberId?: number } = {},
): Promise<PrebookingConfirmation> {
  const where: string[] = [
    "ceb.status = 'booked'", 'ceb.prebooked_at IS NOT NULL',
    "ce.status = 'scheduled'", 'ce.deleted_at IS NULL', 'ce.starts_at > UTC_TIMESTAMP()',
  ];
  const params: unknown[] = [];
  if (scope.gymId) { where.push('ceb.gym_id = ?'); params.push(scope.gymId); }
  if (scope.memberId != null) { where.push('ceb.member_id = ?'); params.push(scope.memberId); }
  const { rows } = await db.query(
    `SELECT ceb.id, ceb.gym_id, ceb.member_id, ceb.calendar_event_id, ceb.professional_service_id, ce.activity_type_id
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ${where.join(' AND ')}
      ORDER BY ce.starts_at, ceb.id
      LIMIT ${PREBOOKING_CONFIRMATION_MAX_PER_RUN}`,
    params,
  );

  let confirmed = 0;
  for (const r of rows as any[]) {
    const done = await db.transaction(async (tx) => {
      const { rows: lock } = await tx.query(
        "SELECT id FROM calendar_event_bookings WHERE id = ? AND gym_id = ? AND status = 'booked' AND prebooked_at IS NOT NULL FOR UPDATE",
        [r.id, r.gym_id],
      );
      if (lock.length === 0) return false;
      const outcome = await reserveForBooking(
        tx, r.gym_id, Number(r.member_id), Number(r.id), Number(r.calendar_event_id),
        Number(r.activity_type_id), r.professional_service_id == null ? null : Number(r.professional_service_id), SYSTEM_ACTOR,
      );
      if (outcome === 'no_available') return false;
      await tx.query(
        'UPDATE calendar_event_bookings SET prebooked_at = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
        [SYSTEM_ACTOR, r.id, r.gym_id],
      );
      return true;
    });
    if (done) confirmed += 1;
  }
  return { checked: rows.length, confirmed, still_prebooked: rows.length - confirmed };
}
