/**
 * #4542 stage 1 — the one Save of a staff Professional Services selection on a
 * Calendar Event (`POST /bookings/batch`): the service first, then every member
 * the selection names, written in one transaction or not at all.
 *
 * - The service must be one the occurrence offers (`loadServiceCapacityViews()`),
 *   and not blocked by another service already holding places (#4388).
 * - A Family Only service takes members of one Family: the first member named is
 *   the initiator (`booked_by_member_id`), and the family's rows share one unit
 *   while the service's Sharing Type is `family` (`reserveForBooking()` decides,
 *   #4493). An Open service books each member individually.
 * - The limits (`exceededParticipantLimits()`) are checked under the occurrence's
 *   row lock. Any exceeded limit answers `409 capacity_exceeded` naming each one,
 *   with nothing written; `confirm_over_capacity: true` is staff's explicit
 *   *Save* and books past them.
 * - There is no eligibility override and no negative balance: every member is
 *   booked through the gate (`professional_service_required` refuses a member
 *   without the service), and a row the wallet could not reserve a unit for is
 *   refused (`no_available_balance`) even when capacity was confirmed — the
 *   over-capacity `force` must never stand in for a balance. Wallets are locked
 *   per family by `reserveForBooking()`, which serialises concurrent saves.
 *   One refusal rolls every row back.
 *
 * The caller sends notifications only after this returns (the commit).
 */
import { db, type Tx } from '../infra/db';
import { bookMemberOnSession } from './bookings';
import { loadServiceCapacityViews, loadOccupyingServiceIds } from './service-capacity';
import { loadEligibleAssignees } from './product-assignee';
import { isBlockedByOtherService } from '../domain/serviceCapacity';
import { isFamilyGroupService } from '../domain/familyGroupBooking';
import { PLACE_HOLDING_STATUSES_SQL } from '../domain/bookingStatus';
import { exceededParticipantLimits, exceedsAMaximum, type ExceededLimit, type ParsedParticipantSave } from '../domain/participantSaveLimits';

export interface ParticipantSaveResult {
  booking_ids: number[];
  member_ids: number[];
  over_capacity: boolean;
  event: { id: number; title: string; starts_at: string };
}

const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, code, ...extra });

/**
 * Lock the Professional Services wallet of every selected member — the family row,
 * else the member row, the rows `lockWallet()` serialises on — with **locking reads
 * only**, before the transaction's first plain read. InnoDB fixes a REPEATABLE READ
 * snapshot at the first non-locking read, so a save that waited here for a
 * concurrent save of the same wallet still sees the units that save reserved;
 * taking the lock later (as `reserveForBooking()` does, after the caller's own
 * reads) would answer from a snapshot that predates them and let two concurrent
 * saves spend one unit twice. Families are locked in id order, after the
 * occurrence row, the order every booking path takes them in.
 */
async function lockWalletsFirst(tx: Tx, gymId: string, memberIds: number[]): Promise<void> {
  const ph = memberIds.map(() => '?').join(', ');
  const { rows } = await tx.query<any>(
    `SELECT member_id, family_id FROM family_members WHERE gym_id = ? AND member_id IN (${ph}) FOR SHARE`,
    [gymId, ...memberIds],
  );
  const familyIds = [...new Set(rows.map((r: any) => Number(r.family_id)))].sort((a, b) => a - b);
  for (const familyId of familyIds) {
    await tx.query('SELECT id FROM families WHERE id = ? AND gym_id = ? FOR UPDATE', [familyId, gymId]);
  }
  const inFamily = new Set(rows.map((r: any) => Number(r.member_id)));
  for (const memberId of [...memberIds].sort((a, b) => a - b).filter((id) => !inFamily.has(id))) {
    await tx.query('SELECT id FROM members WHERE id = ? AND gym_id = ? FOR UPDATE', [memberId, gymId]);
  }
}

export async function saveEventParticipants(
  gymId: string, input: ParsedParticipantSave, actor: string | null,
): Promise<ParticipantSaveResult> {
  return db.transaction(async (tx: Tx) => {
    const { eventId, serviceId, memberIds, confirmOverCapacity } = input;
    // The occurrence row lock is the one `bookMemberOnSession()` takes too: it is
    // what serialises two saves of the same occurrence (re-entrant in this tx).
    // Locking reads only until the wallets are held (`lockWalletsFirst()`).
    const { rows: locked } = await tx.query<any>(
      'SELECT id FROM calendar_events WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE', [eventId, gymId]);
    if (locked.length === 0) throw refuse(404, 'not_found', 'Session not found');
    await lockWalletsFirst(tx, gymId, memberIds);
    const { rows: ev } = await tx.query<any>(
      `SELECT ce.id, ce.status, ce.starts_at, ce.activity_type_id, COALESCE(at.name, ce.title) AS title,
              NULLIF(COALESCE(ce.capacity, at.max_capacity), 0) AS own_capacity,
              COALESCE(ce.image_url, at.image_url) AS image_url, ce.image_thumbnail_url,
              sp.id AS space_id, sp.name AS space_name, NULLIF(sp.capacity, 0) AS space_capacity,
              sp.image_url AS space_image_url, sp.image_thumbnail_url AS space_image_thumbnail_url
         FROM calendar_events ce
         LEFT JOIN activity_types at ON at.id = ce.activity_type_id
         LEFT JOIN spaces sp ON sp.id = ce.space_id
        WHERE ce.id = ? AND ce.gym_id = ?`,
      [eventId, gymId],
    );
    if (ev.length === 0) throw refuse(404, 'not_found', 'Session not found');
    const event = ev[0];
    if (event.status !== 'scheduled') throw refuse(400, 'not_open', 'Session is not open for bookings');

    const offered = (await loadServiceCapacityViews(tx, gymId, [eventId])).get(eventId) ?? [];
    if (!offered.some((s) => Number(s.id) === serviceId)) {
      throw refuse(400, 'service_not_offered', 'This event does not offer the selected Professional Service');
    }
    if (isBlockedByOtherService(await loadOccupyingServiceIds(tx, gymId, eventId), serviceId)) {
      throw refuse(409, 'service_unavailable', 'Another Professional Service already holds places on this event');
    }
    const { rows: svcRows } = await tx.query<any>(
      `SELECT id, name, max_capacity, min_participants, booking_type, image_url, image_thumbnail_url
         FROM professional_services WHERE id = ? AND deleted_at IS NULL`,
      [serviceId],
    );
    const svc = svcRows[0];
    const familyOnly = isFamilyGroupService(svc);

    const ph = memberIds.map(() => '?').join(', ');
    const { rows: members } = await tx.query<any>(
      `SELECT id, name FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${ph})`,
      [gymId, ...memberIds],
    );
    const nameOf = new Map<number, string>(members.map((m: any) => [Number(m.id), m.name]));
    const missing = memberIds.filter((id) => !nameOf.has(id));
    if (missing.length > 0) throw refuse(404, 'member_not_found', 'Member not found', { member_ids: missing });

    const { rows: existing } = await tx.query<any>(
      `SELECT member_id FROM calendar_event_bookings
        WHERE gym_id = ? AND calendar_event_id = ? AND status <> 'cancelled' AND member_id IN (${ph})`,
      [gymId, eventId, ...memberIds],
    );
    if (existing.length > 0) {
      throw refuse(409, 'already_booked', 'A selected member already has a booking for this event',
        { member_ids: existing.map((r: any) => Number(r.member_id)) });
    }

    if (familyOnly) {
      const family = new Set((await loadEligibleAssignees(tx, gymId, memberIds[0])).map((m) => m.member_id));
      family.add(memberIds[0]);
      const outsiders = memberIds.filter((id) => !family.has(id));
      if (outsiders.length > 0) {
        throw refuse(400, 'participant_not_in_family', 'Every selected member must belong to the same Family', { member_ids: outsiders });
      }
    }

    const { rows: counts } = await tx.query<any>(
      `SELECT COUNT(*) AS total, COALESCE(SUM(professional_service_id = ?), 0) AS service
         FROM calendar_event_bookings
        WHERE gym_id = ? AND calendar_event_id = ? AND status IN ${PLACE_HOLDING_STATUSES_SQL}`,
      [serviceId, gymId, eventId],
    );
    const limits: ExceededLimit[] = exceededParticipantLimits({
      adding: memberIds.length,
      service: {
        id: Number(svc.id), name: svc.name, image_url: svc.image_url ?? null, image_thumbnail_url: svc.image_thumbnail_url ?? null,
        maxCapacity: svc.max_capacity == null ? null : Number(svc.max_capacity),
        minParticipants: svc.min_participants == null ? null : Number(svc.min_participants),
        familyOnly, occupied: Number(counts[0].service),
      },
      space: event.space_id == null ? null : {
        id: Number(event.space_id), name: event.space_name, image_url: event.space_image_url ?? null,
        image_thumbnail_url: event.space_image_thumbnail_url ?? null,
        capacity: event.space_capacity == null ? null : Number(event.space_capacity),
      },
      event: {
        id: Number(event.id), name: event.title, image_url: event.image_url ?? null,
        image_thumbnail_url: event.image_thumbnail_url ?? null,
        // #4622: an Activity occurrence offering Professional Services is not
        // limited by its Activity's capacity: a service with a maximum is held to
        // that maximum and the Space only. One with no maximum keeps the Activity's.
        capacity: event.own_capacity == null
          || (event.activity_type_id != null && svc.max_capacity != null && Number(svc.max_capacity) > 0)
          ? null : Number(event.own_capacity),
      },
      eventOccupied: Number(counts[0].total),
    });
    if (limits.length > 0 && !confirmOverCapacity) {
      throw refuse(409, 'capacity_exceeded', 'The selection is outside the capacity of the Professional Service or the Space', { limits });
    }
    // The gate needs `force` only past a maximum (the event's effective capacity
    // is the lowest of the three); a missed minimum books as usual.
    const force = confirmOverCapacity && exceedsAMaximum(limits);

    const bookingIds: number[] = [];
    for (const memberId of memberIds) {
      let row: any;
      try {
        row = await bookMemberOnSession(gymId, memberId, eventId, force, false, tx, false, actor, serviceId, true);
      } catch (err: any) {
        throw Object.assign(err, { member_ids: [memberId], member_name: nameOf.get(memberId) });
      }
      if (row.status !== 'booked') {
        throw refuse(409, 'group_requires_places', 'There are not enough places for every selected member',
          { member_ids: [memberId], member_name: nameOf.get(memberId) });
      }
      // `force` waives the gate's `no_available_balance` refusal for staff's
      // over-capacity add; a balance is never waived here, so the row must hold a unit.
      const { rows: held } = await tx.query<any>(
        "SELECT 1 FROM professional_service_reservations WHERE gym_id = ? AND calendar_event_booking_id = ? AND status = 'reserved' LIMIT 1",
        [gymId, row.id],
      );
      if (held.length === 0) {
        throw refuse(409, 'no_available_balance', 'No Professional Service sessions are available: all of them are already booked',
          { member_ids: [memberId], member_name: nameOf.get(memberId) });
      }
      bookingIds.push(Number(row.id));
    }

    if (familyOnly) {
      await tx.query(
        `UPDATE calendar_event_bookings SET booked_by_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE gym_id = ? AND id IN (${bookingIds.map(() => '?').join(', ')})`,
        [memberIds[0], actor, gymId, ...bookingIds],
      );
    }

    return {
      booking_ids: bookingIds,
      member_ids: memberIds,
      over_capacity: limits.length > 0,
      event: { id: Number(event.id), title: event.title, starts_at: event.starts_at },
    };
  });
}
