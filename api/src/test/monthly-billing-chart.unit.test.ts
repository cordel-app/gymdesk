// #3576 — the pure rules of Finance → Dashboard's monthly billing chart.

import { describe, expect, it } from 'vitest';
import { buildMonthlyBillingChart, chartMonths, persistedEventMonth, type ChartEventInput } from '../domain/monthlyBillingChart';

const TODAY = '2026-11-20';
const months = chartMonths(TODAY);

function event(over: Partial<ChartEventInput>): ChartEventInput {
  return {
    event_type: 'payment_recorded', amount: 10, billing_date: '2026-12-01', created_at: '2026-11-01 10:00:00',
    is_scheduled: true, status: 'scheduled', cancelled: false, latest_tx_status: null, paid_at: null, ...over,
  };
}

describe('chartMonths', () => {
  it('is 18 calendar months starting with the current one, across a year end', () => {
    expect(months).toHaveLength(18);
    expect(months[0]).toEqual({ month: '2026-11', start: '2026-11-01', end: '2026-11-30' });
    expect(months[2]).toEqual({ month: '2027-01', start: '2027-01-01', end: '2027-01-31' });
    expect(months[3].end).toBe('2027-02-28');
    expect(months[17].month).toBe('2028-04');
  });
});

describe('persistedEventMonth', () => {
  it('counts a scheduled event in the month it is due', () => {
    expect(persistedEventMonth(event({}), months)).toEqual({ month: '2026-12', bucket: 'scheduled' });
  });

  it('counts a payment made this month for a future due date in the current month only', () => {
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'paid', latest_tx_status: 'completed', paid_at: '2026-11-05 08:00:00', billing_date: '2027-03-01' }), months))
      .toEqual({ month: '2026-11', bucket: 'paid' });
  });

  it('does not count a payment for a past due date, or one paid before this month', () => {
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'paid', latest_tx_status: 'completed', paid_at: '2026-11-05', billing_date: '2026-10-01' }), months)).toBeNull();
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'paid', latest_tx_status: 'completed', paid_at: '2026-10-28', billing_date: '2026-12-01' }), months)).toBeNull();
  });

  it('keeps a pending, failed or overdue event in its due month and drops waived and cancelled ones (#3816 stage 4)', () => {
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'pending', latest_tx_status: 'pending' }), months)?.month).toBe('2026-12');
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'failed', latest_tx_status: 'failed' }), months)?.month).toBe('2026-12');
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'overdue', event_type: 'failed_billing' }), months)?.month).toBe('2026-12');
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'waived', event_type: 'waived_billing' }), months)).toBeNull();
    expect(persistedEventMonth(event({ status: 'cancelled', cancelled: true }), months)).toBeNull();
    // The status is the persisted one, never the latest attempt: an expired attempt on a
    // still-scheduled obligation leaves it owed, and a stored `waived` is not owed whatever the attempt says.
    expect(persistedEventMonth(event({ status: 'scheduled', latest_tx_status: 'expired' }), months)?.month).toBe('2026-12');
    expect(persistedEventMonth(event({ is_scheduled: false, status: 'waived', latest_tx_status: 'failed' }), months)).toBeNull();
  });

  it('ignores events outside the horizon and non-billing rows', () => {
    expect(persistedEventMonth(event({ billing_date: '2026-10-31' }), months)).toBeNull();
    expect(persistedEventMonth(event({ billing_date: '2028-05-01' }), months)).toBeNull();
    expect(persistedEventMonth(event({ event_type: 'card_verification' }), months)).toBeNull();
  });
});

describe('buildMonthlyBillingChart', () => {
  it('sums persisted and forecast amounts per month to the cent', () => {
    const chart = buildMonthlyBillingChart({
      today: TODAY,
      events: [
        event({ amount: 10.1 }),
        event({ amount: 0.2 }),
        event({ is_scheduled: false, status: 'paid', latest_tx_status: 'completed', paid_at: '2026-11-02', billing_date: '2027-01-01', amount: 5 }),
      ],
      forecast: [{ date: '2027-01-01', amount: 20 }, { date: '2027-02-01', amount: 0 }, { date: '2030-01-01', amount: 7 }],
    });
    expect(chart.months[0]).toMatchObject({ paid: 5, scheduled: 0, forecasted: 0, total: 5 });
    expect(chart.months[1]).toMatchObject({ scheduled: 10.3, total: 10.3 });
    expect(chart.months[2]).toMatchObject({ forecasted: 20, total: 20 });
    expect(chart.months[3].total).toBe(0);
  });
});
