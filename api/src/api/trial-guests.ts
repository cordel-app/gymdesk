/**
 * #4877 — the writes of a Trial Guest: a place on an occurrence for someone who is
 * not a Member. The guest is a `booked` row of `calendar_event_bookings` with no
 * `member_id`, so every count, capacity and Full rule that reads the table counts
 * them. They have no wallet: nothing is reserved, spent or returned for them.
 *
 * On an event that offers no Professional Service the guest takes a place of the
 * event alone, as a Member does there.
 *
 * The capacity rule is the booking gate's own (`effectiveEventCapacitySql()` and
 * `loadServiceOccupancy()`), and there is no over-capacity override and no waiting
 * list for a guest.
 *
 * A guest's row is deleted, never cancelled, so their contact details and remarks
 * go with it.
 */
import { db, type Tx } from '../infra/db';
import type { TenantContext } from '../infra/tenantContext';
import { resolveRequestActor } from '../domain/auditActor';
import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { PLACE_HOLDING_STATUSES_SQL } from '../domain/bookingStatus';
import { isBlockedByOtherService, isServiceFull } from '../domain/serviceCapacity';
import type { TrialGuestInput } from '../domain/trialGuest';
import { loadOccupyingServiceIds, loadServiceCapacityViews, loadServiceOccupancy } from './service-capacity';

const refuse = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code });

export async function bookTrialGuest(
  ctx: TenantContext, guest: TrialGuestInput,
): Promise<{ bookingId: number; standalone: boolean }> {
  const { gymId } = ctx;
  const { eventId, serviceId } = guest;
  return db.transaction(async (tx: Tx) => {
    // The occurrence row lock is the one every booking takes: it serialises two
    // bookings of the last place.
    const { rows } = await tx.query<any>(
      `SELECT ce.status, ce.center_id, ce.activity_type_id, ce.starts_at > UTC_TIMESTAMP() AS is_future,
              ${effectiveEventCapacitySql()} AS effective_capacity
         FROM calendar_events ce
         LEFT JOIN activity_types at ON at.id = ce.activity_type_id
        WHERE ce.id = ? AND ce.gym_id = ? AND ce.deleted_at IS NULL FOR UPDATE`,
      [eventId, gymId],
    );
    const event = rows[0];
    if (!event) throw refuse(404, 'not_found', 'Session not found');
    if (event.status !== 'scheduled') throw refuse(400, 'not_open', 'Session is not open for bookings');
    if (!Number(event.is_future)) throw refuse(400, 'session_started', 'A trial guest can only be added to a future event');

    const offered = (await loadServiceCapacityViews(tx, gymId, [eventId])).get(eventId) ?? [];
    if (serviceId === null && offered.length > 0) {
      throw refuse(400, 'professional_service_required', 'Select the Professional Service first');
    }
    if (serviceId !== null && !offered.some((s) => Number(s.id) === serviceId)) {
      throw refuse(400, 'service_not_offered', 'This event does not offer the selected Professional Service');
    }
    if (isBlockedByOtherService(await loadOccupyingServiceIds(tx, gymId, eventId), serviceId)) {
      throw refuse(409, 'service_unavailable', 'Another Professional Service already holds places on this event');
    }

    // #4576: a standalone event with no limit from any source has no ceiling.
    const standalone = event.activity_type_id == null;
    const capacity = event.effective_capacity == null && standalone ? Infinity : Number(event.effective_capacity);
    const { rows: counts } = await tx.query<any>(
      `SELECT COUNT(*) AS booked FROM calendar_event_bookings
        WHERE gym_id = ? AND calendar_event_id = ? AND status IN ${PLACE_HOLDING_STATUSES_SQL}`,
      [gymId, eventId],
    );
    if (serviceId !== null) {
      const service = await loadServiceOccupancy(tx, gymId, eventId, serviceId, capacity);
      if (isServiceFull(service.occupied, service.capacity)) {
        throw refuse(409, 'service_full', 'This service is full for this session');
      }
    }
    if (Number(counts[0].booked) >= capacity) throw refuse(409, 'session_full', 'This session is full');

    const { insertId } = await tx.query(
      `INSERT INTO calendar_event_bookings
         (gym_id, center_id, calendar_event_id, status, booked_at, created_by, professional_service_id,
          guest_name, guest_phone, guest_email, guest_remarks)
       VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?)`,
      [gymId, event.center_id, eventId, resolveRequestActor(ctx), serviceId,
        guest.name, guest.phone, guest.email, guest.remarks],
    );
    return { bookingId: Number(insertId), standalone };
  });
}

/** Removes the guests of events that are cancelled or removed, with everything stored about them. */
export async function deleteTrialGuests(q: Pick<Tx, 'query'>, gymId: string, eventIds: number[]): Promise<void> {
  if (eventIds.length === 0) return;
  await q.query(
    `DELETE FROM calendar_event_bookings
      WHERE gym_id = ? AND member_id IS NULL AND calendar_event_id IN (${eventIds.map(() => '?').join(', ')})`,
    [gymId, ...eventIds],
  );
}
