/**
 * #4521: the Recurring Bookings run counts **booking occurrences** — one date of one stored
 * weekly slot of one Member — never Members.
 *
 * Every occurrence the run considers lands in exactly one outcome:
 *
 *   created  the booking pass booked it (`bookSelectedSlots()` → `booked`, Pre-booked included);
 *   updated  `settlePrebookings()` changed its existing booking this run (a Pre-booked session
 *            confirmed or released);
 *   skipped  the booking pass left it as it was, for the reason the pass gives (already held,
 *            full, not scheduled, no session that day, not eligible, …);
 *   failed   booking it threw, or the Member's whole pass threw (counted once: the run cannot
 *            tell how many dates that pass would have reached).
 *
 * An occurrence settlement changed is usually seen again by the booking pass (a confirmed
 * session reads as *already booked*); that result is not counted a second time. So
 * `processed = created + updated + skipped + failed` holds by construction, and the skip
 * alerts (`notified`) stay a separate count of notifications, never an outcome.
 */
import type { SlotRunReport } from './personalTrainingSlots';

/** The identity of one booking occurrence across the run. */
export function bookingOccurrenceKey(gymId: string, memberId: number, calendarEventId: number): string {
  return `${gymId}:${memberId}:${calendarEventId}`;
}

/** How many of the occurrences settlement changed belong to one Member. */
export function settledForMember(settled: ReadonlySet<string>, gymId: string, memberId: number): number {
  const prefix = `${gymId}:${memberId}:`;
  let n = 0;
  for (const key of settled) if (key.startsWith(prefix)) n += 1;
  return n;
}

export interface OccurrenceOutcomes {
  created: number;
  skipped: number;
  failed: number;
}

/**
 * The outcomes of one Member's booking pass, leaving out every occurrence whose booking
 * settlement already changed this run (`settled`, keyed by `bookingOccurrenceKey()`): that
 * occurrence is counted once, as updated. Pure.
 */
export function countPassOutcomes(
  gymId: string,
  memberId: number,
  slots: SlotRunReport[],
  settled: ReadonlySet<string>,
): OccurrenceOutcomes {
  const out: OccurrenceOutcomes = { created: 0, skipped: 0, failed: 0 };
  for (const slot of slots) {
    for (const r of slot.results) {
      if (r.calendar_event_id != null && settled.has(bookingOccurrenceKey(gymId, memberId, r.calendar_event_id))) continue;
      if (r.outcome === 'booked') out.created += 1;
      else if (r.outcome === 'skipped') out.skipped += 1;
      else out.failed += 1;
    }
  }
  return out;
}
