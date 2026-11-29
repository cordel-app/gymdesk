import { describe, it, expect } from 'vitest';
import { focusEventIdFromSearch, focusedEventSection, splitPaymentsTabEvents, splitPastEvents, initialExpandedEventIds, PAYMENTS_TAB_INITIAL_OPEN, isUnresolvedEvent, type PaymentsTabEvent } from '../app/[locale]/members/paymentsTabView';

const ev = (id: number | null, status: string, date: string, type?: 'real' | 'virtual'): PaymentsTabEvent => ({
  id, type, status, billing_date: date, created_at: null, amount: '10.00', event_type: 'payment_recorded', plan_name: null,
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

  it('reads unresolved from the API-derived status only', () => {
    expect(isUnresolvedEvent('paid')).toBe(false);
    expect(isUnresolvedEvent('failed')).toBe(true);
  });

  it('#3435 stage 2: a cancelled event is resolved, listed under Past and can be the Last one', () => {
    expect(isUnresolvedEvent('cancelled')).toBe(false);
    const { unresolved, past } = splitPaymentsTabEvents([
      ev(1, 'paid', '2026-01-01'), ev(2, 'cancelled', '2026-03-01'), ev(3, 'scheduled', '2026-12-01'),
      ev(4, 'pending', '2026-10-02'), ev(5, 'failed', '2026-10-01'),
    ]);
    expect(unresolved.map((e) => e.id)).toEqual([5, 4, 3]);
    expect(past.map((e) => e.id)).toEqual([2, 1]);
    expect(splitPastEvents(past).last?.id).toBe(2);
  });

  describe('Last billing event (#2778)', () => {
    it('shows the newest past event once and keeps the rest in their order', () => {
      const { past } = splitPaymentsTabEvents([
        ev(1, 'paid', '2026-01-01'), ev(2, 'failed', '2026-10-01'), ev(5, 'waived', '2026-02-01'), ev(7, 'paid', '2026-03-01'),
      ]);
      const { last, rest } = splitPastEvents(past);
      expect(last?.id).toBe(7);
      expect(rest.map((e) => e.id)).toEqual([5, 1]);
    });

    it('a single past event is the last one and leaves Past empty', () => {
      const { last, rest } = splitPastEvents([ev(1, 'paid', '2026-01-01')]);
      expect(last?.id).toBe(1);
      expect(rest).toEqual([]);
    });

    it('no past events means no last one', () => {
      expect(splitPastEvents([])).toEqual({ last: null, rest: [] });
    });

    it('starts with the last event row expanded onto its lines, and no other', () => {
      const { past } = splitPaymentsTabEvents([ev(1, 'paid', '2026-01-01'), ev(7, 'paid', '2026-03-01'), ev(2, 'failed', '2026-10-01')]);
      expect(initialExpandedEventIds(splitPastEvents(past).last)).toEqual([7]);
      expect(initialExpandedEventIds(null)).toEqual([]);
    });

    it('opens Unresolved and Last, keeps Past closed', () => {
      expect(PAYMENTS_TAB_INITIAL_OPEN).toEqual({ unresolved: true, last: true, past: false });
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
    const sections = { unresolved: [{ id: 1 }], last: { id: 2 }, rest: [{ id: 3 }] };
    expect(focusedEventSection(1, sections)).toBe('unresolved');
    expect(focusedEventSection(2, sections)).toBe('last');
    expect(focusedEventSection(3, sections)).toBe('past');
    expect(focusedEventSection(9, sections)).toBeNull();
  });
  it('keeps an overdue event among the unresolved ones', () => {
    expect(isUnresolvedEvent('overdue')).toBe(true);
  });
});
