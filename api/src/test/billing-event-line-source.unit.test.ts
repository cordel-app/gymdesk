import { describe, expect, it } from 'vitest';
import { groupBillingEventsByDate } from '../domain/billingEventSimulation';

// #3572 — the Members App labels a forecast line Plan or Product from the line's
// own origin (#3254), so the date grouping must carry the engine's `source`.
describe('groupBillingEventsByDate carries each line\'s origin', () => {
  const line = (over: Record<string, unknown>) => ({
    kind: 'product', label: 'Locker', product_id: 7, quantity: 1, unit_price: 10,
    regular_price: 10, actual_charge: 10, prepaid_periods: null, benefits: [], ...over,
  });
  const simulation = {
    sections: [{ events: [{ date: '2026-12-01', lines: [
      line({ kind: 'membership_fee', label: 'Premium', product_id: null, source: 'plan' }),
      line({ label: 'Towel', product_id: 8, source: 'plan' }),
      line({ source: 'product' }),
      line({ label: 'Legacy', product_id: 9 }),
    ] }] }],
  } as any;

  it('keeps plan, product, and no source where the builder set none', () => {
    const { dates } = groupBillingEventsByDate(simulation, new Map());
    expect(dates[0].lines.map((l) => l.source)).toEqual(['plan', 'plan', 'product', undefined]);
    expect(dates[0].total).toBe(40);
  });
});
