/**
 * #4521: the Recurring Bookings run counts booking occurrences, and an occurrence whose
 * booking the run's Pre-booked settlement already changed is counted once, as updated.
 */
import { describe, expect, it } from 'vitest';
import {
  bookingOccurrenceKey, countPassOutcomes, settledForMember,
} from '../domain/recurringBookingMetrics';
import type { SlotRunReport } from '../domain/personalTrainingSlots';

function slot(results: SlotRunReport['results']): SlotRunReport {
  return { selection: {} as SlotRunReport['selection'], slot: null, results } as SlotRunReport;
}

const GYM = 'gym-a';

describe('countPassOutcomes', () => {
  it('counts every occurrence of every slot in exactly one outcome', () => {
    const slots = [
      slot([
        { date: '2027-01-04', calendar_event_id: 1, outcome: 'booked', booking_id: 10 },
        { date: '2027-01-11', calendar_event_id: 2, outcome: 'skipped', reason: 'full' },
        { date: '2027-01-18', calendar_event_id: null, outcome: 'skipped', reason: 'no_occurrence' },
      ]),
      slot([
        { date: '2027-01-05', calendar_event_id: 3, outcome: 'failed', reason: 'boom' },
        { date: '2027-01-12', calendar_event_id: 4, outcome: 'booked', prebooked: true },
      ]),
    ];
    expect(countPassOutcomes(GYM, 7, slots, new Set())).toEqual({ created: 2, skipped: 2, failed: 1 });
  });

  it('leaves out an occurrence settlement already changed, so it is not counted twice', () => {
    const slots = [slot([
      // Confirmed by settlement, so the booking pass reads it as already held.
      { date: '2027-01-04', calendar_event_id: 1, outcome: 'skipped', reason: 'already_booked' },
      { date: '2027-01-11', calendar_event_id: 2, outcome: 'booked' },
    ])];
    const settled = new Set([bookingOccurrenceKey(GYM, 7, 1)]);
    expect(countPassOutcomes(GYM, 7, slots, settled)).toEqual({ created: 1, skipped: 0, failed: 0 });
    // The same event id for another Member, or in another gym, is a different occurrence.
    expect(countPassOutcomes(GYM, 8, slots, settled)).toEqual({ created: 1, skipped: 1, failed: 0 });
    expect(countPassOutcomes('gym-b', 7, slots, settled)).toEqual({ created: 1, skipped: 1, failed: 0 });
  });
});

describe('settledForMember', () => {
  it('counts only that Member’s settled occurrences', () => {
    const settled = new Set([
      bookingOccurrenceKey(GYM, 7, 1), bookingOccurrenceKey(GYM, 7, 2),
      bookingOccurrenceKey(GYM, 70, 3), bookingOccurrenceKey('gym-b', 7, 4),
    ]);
    expect(settledForMember(settled, GYM, 7)).toBe(2);
    expect(settledForMember(settled, GYM, 70)).toBe(1);
    expect(settledForMember(settled, GYM, 9)).toBe(0);
  });
});
