/**
 * #4602: where an alert about a staff booking change takes the member — the
 * Calendar, opened on the event's day with that event's sheet showing.
 *
 * A pure module so the Alerts page and the push tap build the same link, and
 * the Calendar page reads it back with the same names.
 */
import { notificationTapPath } from './native';

/** The Staff booking alerts that open their event (`domain/staffBookingAlerts.ts`). */
export const STAFF_BOOKING_ALERT_TYPES = [
  'staff_booking_added',
  'staff_booking_cancelled',
  'staff_booking_waitlisted',
] as const;

export function isStaffBookingAlert(type: string): boolean {
  return (STAFF_BOOKING_ALERT_TYPES as readonly string[]).includes(type);
}

/** The query parameters the Calendar page reads. */
export const CALENDAR_EVENT_PARAM = 'event';
export const CALENDAR_DATE_PARAM = 'date';

export interface AlertLinkSource {
  type: string;
  entity_type?: string | null;
  entity_id?: number | string | null;
  payload?: { starts_at?: unknown } | null;
}

function positiveId(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * `/{locale}/calendar?event=<id>&date=<starts_at>` for a Staff booking alert
 * about a session; `null` for every other alert, which keeps opening nothing.
 * The date is the payload's own instant, so the Calendar opens on that day.
 */
export function alertEventPath(locale: string, alert: AlertLinkSource): string | null {
  if (!isStaffBookingAlert(alert.type) || alert.entity_type !== 'session') return null;
  const id = positiveId(alert.entity_id);
  if (id === null) return null;
  const params = new URLSearchParams({ [CALENDAR_EVENT_PARAM]: String(id) });
  const startsAt = alert.payload?.starts_at;
  if (typeof startsAt === 'string' && !Number.isNaN(Date.parse(startsAt))) params.set(CALENDAR_DATE_PARAM, startsAt);
  return `/${locale}/calendar?${params.toString()}`;
}

export interface CalendarDeepLink {
  eventId: number;
  /** The day to open on (an ISO instant); `null` keeps the calendar's own. */
  date: string | null;
}

/** The deep link a Calendar URL carries, or `null` when it carries none (or a malformed one). */
export function parseCalendarDeepLink(search: string): CalendarDeepLink | null {
  const params = new URLSearchParams(search);
  const eventId = positiveId(params.get(CALENDAR_EVENT_PARAM));
  if (eventId === null) return null;
  const raw = params.get(CALENDAR_DATE_PARAM);
  const date = raw && !Number.isNaN(Date.parse(raw)) ? raw : null;
  return { eventId, date };
}

/**
 * The push tap's destination (#1072 WP2 opened the Alerts list for every
 * type): a Staff booking alert opens its event, every other alert the list.
 * `data` is FCM's string-valued block (`buildPushMessage()`).
 */
export function pushTapPath(locale: string, data: Record<string, unknown> | null | undefined): string {
  const fallback = notificationTapPath(locale);
  if (!data || typeof data.type !== 'string') return fallback;
  let payload: { starts_at?: unknown } | null = null;
  if (typeof data.payload === 'string') {
    try { payload = JSON.parse(data.payload); } catch { payload = null; }
  }
  return alertEventPath(locale, {
    type: data.type,
    entity_type: typeof data.entity_type === 'string' ? data.entity_type : null,
    entity_id: typeof data.entity_id === 'string' || typeof data.entity_id === 'number' ? data.entity_id : null,
    payload,
  }) ?? fallback;
}
