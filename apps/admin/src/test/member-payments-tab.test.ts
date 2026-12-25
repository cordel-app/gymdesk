import { describe, it, expect } from 'vitest';
import { focusEventIdFromSearch, focusedEventSection, splitPaymentsTabEvents, initialExpandedEventIds, PAYMENTS_TAB_INITIAL_OPEN, type PaymentsTabEvent } from '../app/[locale]/members/paymentsTabView';

// `is_unresolved` is the API's answer (`isUnresolvedBillingEvent()`, #4761): by default what it reports for a €10 event.
const ev = (
  id: number | null, status: string, date: string, type?: 'real' | 'virtual',
  is_unresolved = ['scheduled', 'failed', 'overdue', 'pending'].includes(status),
): PaymentsTabEvent => ({
  id, type, status, is_unresolved, billing_date: date, created_at: null, amount: '10.00', event_type: 'payment_recorded', plan_name: null,
});

describe('Member Payments tab (#2099)', () => {
  it('puts failed, pending and scheduled events on top and the rest under past', () => {
    const { unresolved, past } = splitPaymentsTabEvents([
      ev(1, 'paid', '2026-01-01'), ev(2, 'scheduled', '2026-12-01'), ev(3, 'failed', '2026-10-01'),
      ev(4, 'scheduled', '2026-11-01'), ev(5, 'waived', '2026-02-01'), ev(6, 'pending', '2026-10-02'),
    ]);
    expect(unresolved.map((e) => e.id)).toEqual([3, 6, 4, 2]);
    expect(past.map((e) => e.id)).toEqual([5, 1]);
  });

  it('never shows a projected (virtual or id-less) event, whatever its status', () => {
    const { unresolved, past } = splitPaymentsTabEvents([
      ev(null, 'scheduled', '2026-12-01'), ev(9, 'failed', '2026-10-01', 'virtual'), ev(10, 'failed', '2026-10-01'),
    ]);
    expect(unresolved.map((e) => e.id)).toEqual([10]);
    expect(past).toEqual([]);
  });

  it('#4761: lists a failed €0 payment, which the API reports as resolved, under Past', () => {
    const { unresolved, past } = splitPaymentsTabEvents([
      ev(1, 'failed', '2026-10-01', 'real', false), ev(2, 'failed', '2026-10-02'), ev(3, 'paid', '2026-09-01'),
    ]);
    expect(unresolved.map((e) => e.id)).toEqual([2]);
    expect(past.map((e) => e.id)).toEqual([1, 3]);
  });

  it('#3435 stage 2: a cancelled event is resolved, listed under Past and can be its newest row', () => {
    const { unresolved, past } = splitPaymentsTabEvents([
      ev(1, 'paid', '2026-01-01'), ev(2, 'cancelled', '2026-03-01'), ev(3, 'scheduled', '2026-12-01'),
      ev(4, 'pending', '2026-10-02'), ev(5, 'failed', '2026-10-01'),
    ]);
    expect(unresolved.map((e) => e.id)).toEqual([5, 4, 3]);
    expect(past.map((e) => e.id)).toEqual([2, 1]);
    expect(past[0]?.id).toBe(2);
  });

  describe('Past Payments holds the former Last billing event (#3573)', () => {
    it('lists the newest past event once, first, followed by the rest in their order', () => {
      const { past } = splitPaymentsTabEvents([
        ev(1, 'paid', '2026-01-01'), ev(2, 'failed', '2026-10-01'), ev(5, 'waived', '2026-02-01'), ev(7, 'paid', '2026-03-01'),
      ]);
      expect(past.map((e) => e.id)).toEqual([7, 5, 1]);
    });

    it('starts with the newest past event row expanded onto its lines, and no other', () => {
      const { past } = splitPaymentsTabEvents([ev(1, 'paid', '2026-01-01'), ev(7, 'paid', '2026-03-01'), ev(2, 'failed', '2026-10-01')]);
      expect(initialExpandedEventIds(past)).toEqual([7]);
      expect(initialExpandedEventIds([])).toEqual([]);
    });

    it('opens both sections, so the newest past event stays on screen', () => {
      expect(PAYMENTS_TAB_INITIAL_OPEN).toEqual({ unresolved: true, past: true });
    });
  });
});

describe('focus from a Home link (#3569)', () => {
  it('reads the event only for the member the URL names', () => {
    expect(focusEventIdFromSearch('?member=7&tab=payments&billing_event=42', 7)).toBe(42);
    expect(focusEventIdFromSearch('?member=7&tab=payments&billing_event=42', 8)).toBeNull();
    expect(focusEventIdFromSearch('?member=7&billing_event=abc', 7)).toBeNull();
    expect(focusEventIdFromSearch('?member=7', '7')).toBeNull();
  });
  it('finds the section that lists the event', () => {
    const sections = { unresolved: [{ id: 1 }], past: [{ id: 2 }, { id: 3 }] };
    expect(focusedEventSection(1, sections)).toBe('unresolved');
    expect(focusedEventSection(2, sections)).toBe('past');
    expect(focusedEventSection(3, sections)).toBe('past');
    expect(focusedEventSection(9, sections)).toBeNull();
  });
  it('keeps an overdue event among the unresolved ones', () => {
    expect(splitPaymentsTabEvents([ev(1, 'overdue', '2026-10-01')]).unresolved.map((e) => e.id)).toEqual([1]);
  });
});
