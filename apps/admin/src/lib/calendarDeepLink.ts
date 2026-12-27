// #4819 — the Calendar's deep links: `?new=1` (#1754), `?session=<id>` with its
// optional `&date=YYYY-MM-DD` (#4209) and `&edit=1` (#3096). Pure — no React.
//
// The page must hand `parseCalendarDeepLink()` the router's search params
// (`useSearchParams()`), never `window.location.search` read while rendering: on
// a client-side navigation the URL is committed only after the first render, so
// that read sees the previous page's URL and the link is lost.
import { parseCalendarDateParam } from './homeDashboard';
import { allDayDate, gymWallIso } from './gymZoneTime';

export interface CalendarDeepLink {
  create: boolean;
  session: number | null;
  edit: boolean;
  /** The day to open on until the occurrence itself has been read. */
  date: string | null;
}

export function parseCalendarDeepLink(search: string): CalendarDeepLink {
  const q = new URLSearchParams(search);
  const session = Number(q.get('session'));
  return {
    create: q.get('new') === '1',
    session: Number.isInteger(session) && session > 0 ? session : null,
    edit: q.get('edit') === '1',
    date: parseCalendarDateParam(q.get('date')),
  };
}

/** The occurrence a link names, as `GET /class-sessions/:id` or `GET /calendar-events/:id` reports it. */
export interface LinkedCalendarEvent {
  kind: 'session' | 'event';
  row: Record<string, any>;
}

type Fetcher = (path: string) => Promise<Record<string, any>>;

/**
 * Reads the linked occurrence: an Activity's from `/class-sessions`, a standalone
 * event (no Activity) from `/calendar-events`. `null` when neither knows it (it was
 * deleted, or is not this gym's); any other failure is thrown.
 */
export async function loadLinkedCalendarEvent(id: number, get: Fetcher): Promise<LinkedCalendarEvent | null> {
  const orNull = (err: any) => { if (err?.status === 404) return null; throw err; };
  const session = await get(`/class-sessions/${id}`).catch(orNull);
  if (session) return { kind: 'session', row: session };
  const event = await get(`/calendar-events/${id}`).catch(orNull);
  return event ? { kind: 'event', row: event } : null;
}

/** The day the grid shows the occurrence on: its own start in the gym's zone, or an all-day event's date. */
export function linkedEventDay(row: Record<string, any>, timeZone: string): string | null {
  const day = row.all_day ? allDayDate(row.starts_at) : gymWallIso(row.starts_at, timeZone).slice(0, 10);
  return parseCalendarDateParam(day);
}

/** Whether the Calendar's Center filter leaves the occurrence out; one with no Center is listed under all of them. */
export function centerFilterHides(row: Record<string, any>, activeCenterId: number | null): boolean {
  return activeCenterId != null && row.center_id != null && Number(row.center_id) !== activeCenterId;
}
