/**
 * #1391: the Members App's Alerts page files every alert under one of two
 * categories — **Staff** (a person at the gym wrote it) or **Auto** (the
 * platform raised it). It is derived from the type, never stored: a second
 * column would be a second record of a fact the type already carries, and
 * every existing row would need a backfill.
 */
import type { NotificationType } from '../infra/notifications';

export type NotificationCategory = 'staff' | 'auto';

/**
 * Types that a person caused. Everything else is Auto. #4536 adds the two
 * booking alerts raised when staff book, remove or cancel a member's place:
 * their copy is ours (locale keys), but the act is a staff member's, and the
 * payload names who. #4602 adds the third, staff putting a member on a
 * waiting list.
 */
export const STAFF_NOTIFICATION_TYPES: readonly NotificationType[] = [
  'staff_message',
  'staff_booking_added',
  'staff_booking_cancelled',
  // #4602: staff put the member on a waiting list.
  'staff_booking_waitlisted',
];

export function notificationCategory(type: string): NotificationCategory {
  return (STAFF_NOTIFICATION_TYPES as readonly string[]).includes(type) ? 'staff' : 'auto';
}
