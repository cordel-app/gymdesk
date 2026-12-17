import { db } from './db';
import { deliverPushNotifications, type PushTarget } from './push';

export type NotificationType =
  | 'booking_confirmed'
  | 'waitlist_joined'
  | 'promoted_from_waitlist'
  | 'event_cancelled'
  | 'event_updated'
  | 'booking_reminder_24h'
  | 'booking_reminder_1h'
  | 'shared_training_approved'
  | 'shared_training_rejected'
  /** #647 stage 4: a recurring Personal Training date the nightly job could not book. */
  | 'recurring_booking_skipped'
  /**
   * #979: a cancelled event put back on the calendar, with the member's
   * booking still on it. Deliberately not `booking_confirmed` — the member
   * made no new booking (§6, §11), and sending the booking alert would tell
   * them they had just booked something they never touched.
   */
  | 'event_reactivated'
  /**
   * #980 stage 2: the occurrence's waiting list was disabled, so the member is
   * no longer on it (§4/§5). Deliberately not `event_cancelled` — the class is
   * still running and the member never held a booking, so the booking
   * vocabulary would tell them something false.
   */
  | 'waitlist_closed'
  /**
   * #980 stage 2: staff took this one member off the waiting list, with the
   * list itself still there. A different fact from `waitlist_closed`, and the
   * Alerts page words the two differently.
   */
  | 'waitlist_removed'
  /**
   * #1113 §2: the pre-event training reminder, raised by the scheduled run two
   * hours before an occurrence the member holds an active booking on.
   *
   * A third reminder value on purpose. `booking_reminder_24h` and
   * `booking_reminder_1h` above have been declared since migration 087 and are
   * written by nothing; their copy says *"tomorrow"* and *"starting soon"*, so
   * reusing one would make the Alerts page word this alert as something else.
   * They stay unwritten rather than deleted — the CHECK is allowed to be a
   * superset of this union (migration 217's note), never a subset.
   *
   * It is also the only booking alert a member's **own** action can lead to,
   * which is the point of §1/§4: booking, cancelling and leaving a waiting list
   * now raise nothing at all (the UI already said so), and this one is the
   * platform telling them something they did not know.
   */
  | 'booking_reminder_2h'
  /**
   * #1391: a message a staff member wrote by hand (e.g. to the attendees of an
   * event). The one alert whose text is the gym's own rather than a locale key;
   * the Alerts page files it under *Staff*, every other type under *Auto*.
   */
  | 'staff_message'
  /** #1984 stage 2b-1: the other participant of a Duo booking cancelled it, which cancels the whole group. */
  | 'booking_cancelled_by_partner'
  /** #2324: the Activity was deactivated or deleted; one alert per member, never per event. */
  | 'activity_discontinued'
  /**
   * #2901: another member of the family cancelled a Family Only booking, which
   * cancels it for every family member attending. The payload's
   * `cancelled_by_name` names who cancelled; the cancelling member gets none.
   */
  | 'family_booking_cancelled'
  /**
   * #4536: staff booked this member into a session (`POST /bookings`, `POST
   * /bookings/batch`) and the booking came out `booked`. A Staff alert
   * (`STAFF_NOTIFICATION_TYPES`): somebody at the gym acted on the member's
   * behalf, and the payload names who (`sender_first_name`, `sender_staff_id`).
   */
  | 'staff_booking_added'
  /**
   * #4536: staff removed or cancelled this member's place on a session
   * (`DELETE /bookings/:id` on a place-holding booking). A waiting-list entry
   * taken off keeps `waitlist_removed`. Also a Staff alert.
   */
  | 'staff_booking_cancelled'
  /**
   * #4602: staff put this member on a session's waiting list (`POST /bookings`
   * with `waitlist: true`). A Staff alert naming who did it; it replaced the
   * Auto `waitlist_joined` on that path, which no writer raises any more (the
   * value stays for the rows already written).
   */
  | 'staff_booking_waitlisted';

export interface NotificationPayload {
  title: string;
  starts_at?: string;
  [key: string]: unknown;
}

/**
 * #1072 (mobile app WP1): the push copy of a notification.
 *
 * Every writer below ends here, and all of it is deliberately *after* the
 * insert and never awaited. The durable fact is the `member_notifications` row
 * the Members App reads; a push is a courtesy copy of it, so a deployment with
 * no FCM credentials, an unreachable Firebase or a member with no registered
 * device all cost the push and nothing else — never the row, and never the
 * request that wrote it. `deliverPushNotifications()` returns immediately (and
 * does not touch the database at all) when this deployment has no credentials,
 * which is what keeps it inert in tests and in local development.
 */
function push(gymId: string, targets: PushTarget[]): void {
  deliverPushNotifications(gymId, targets);
}

export function sendNotification(
  gymId: string,
  memberId: number,
  type: NotificationType,
  entityType: 'session' | 'event' | null,
  entityId: number | null,
  payload: NotificationPayload,
): void {
  db.query(
    `INSERT INTO member_notifications (gym_id, member_id, type, entity_type, entity_id, payload)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, memberId, type, entityType, entityId, JSON.stringify(payload)],
  ).then(
    () => push(gymId, [{ memberId, type, entityType, entityId, payload }]),
    (err: any) => console.error('[notifications] insert failed:', err),
  );
}

/** One row for `recordNotifications`. */
export interface NotificationRow {
  memberId: number;
  type: NotificationType;
  entityType: 'session' | 'event' | null;
  entityId: number | null;
  payload: NotificationPayload;
}

/**
 * Insert notifications for one gym and *wait* for the result.
 *
 * The fire-and-forget helpers above are right for a request path, where the
 * Member is watching a booking confirm and a notification row is a side
 * effect. #647 stage 4's nightly job is the opposite case: nobody is watching,
 * the run reports how many alerts it raised, and a silently swallowed insert
 * would make that count a lie — and, because the job dedupes against the rows
 * it previously wrote, a lost insert means the same alert is attempted again
 * every night.
 *
 * Returns the number of rows written.
 */
export async function recordNotifications(gymId: string, rows: NotificationRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  const placeholders = rows.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  const params = rows.flatMap((r) => [
    gymId, r.memberId, r.type, r.entityType, r.entityId, JSON.stringify(r.payload),
  ]);
  const { rowCount } = await db.query(
    `INSERT INTO member_notifications (gym_id, member_id, type, entity_type, entity_id, payload)
     VALUES ${placeholders}`,
    params,
  );
  // #1072: the push copy is still fire-and-forget even though the insert is
  // awaited — the caller is a nightly job that reports how many alerts it
  // raised, and that count is about the rows, not about Firebase.
  push(gymId, rows.map((r) => ({
    memberId: r.memberId, type: r.type, entityType: r.entityType, entityId: r.entityId, payload: r.payload,
  })));
  return rowCount;
}

export function sendBulkNotification(
  gymId: string,
  memberIds: number[],
  type: NotificationType,
  entityType: 'session' | 'event' | null,
  entityId: number | null,
  payload: NotificationPayload,
): void {
  if (memberIds.length === 0) return;
  const placeholders = memberIds.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  const params = memberIds.flatMap((id) => [gymId, id, type, entityType, entityId, JSON.stringify(payload)]);
  db.query(
    `INSERT INTO member_notifications (gym_id, member_id, type, entity_type, entity_id, payload) VALUES ${placeholders}`,
    params,
  ).then(
    () => push(gymId, memberIds.map((memberId) => ({ memberId, type, entityType, entityId, payload }))),
    (err: any) => console.error('[notifications] bulk insert failed:', err),
  );
}
