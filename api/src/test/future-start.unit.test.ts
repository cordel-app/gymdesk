// #4696 — which scheduled line a collected prepayment settles, when several could match it.
import { describe, expect, it } from 'vitest';
import { settleObligations, type SettledObligation } from '../domain/futureStart';

const line = (name: string, amount: number) => ({ item_name: name, amount, amount_excl_tax: null }) as any;
const paid = (o: Partial<SettledObligation>): SettledObligation => ({
  lineId: 1, as: 'prepaid', date: '2027-01-01', key: 'fee:0', name: 'Gold', amount: 40, settledAt: '2026-12-22', ...o,
});
const due = (name: string, amount: number, date = '2027-01-01', key = 'fee:0') => ({ date, key, line: line(name, amount) });

describe('settleObligations', () => {
  it('of two plans starting together, settles the one that was pre-paid, whatever their order', () => {
    const out = settleObligations([due('Silver', 30), due('Gold', 40)], [paid({})]);
    expect(out.map((l) => l!.amount)).toEqual([30, 0]);
    expect(out[1]).toMatchObject({ prepaid_by_line_id: 1, prepaid_amount: 40, prepaid_at: '2026-12-22' });
  });

  it('finds a renamed plan, uses a prepayment once and only on its own date', () => {
    const out = settleObligations([due('Gold 2027', 40), due('Gold 2027', 40), due('Gold 2027', 40, '2027-02-01')], [paid({})]);
    expect(out.map((l) => l!.amount)).toEqual([0, 40, 40]);
  });

  it('charges the difference when the price rose, and nothing back when it fell', () => {
    expect(settleObligations([due('Gold', 45)], [paid({})])[0]).toMatchObject({ amount: 5, prepaid_amount: 40 });
    expect(settleObligations([due('Gold', 35)], [paid({})])[0]).toMatchObject({ amount: 0, prepaid_amount: 35 });
  });

  it('a waiver never gives up the charge of another plan starting on the same date', () => {
    expect(settleObligations([due('Silver', 30)], [paid({ as: 'waived', amount: 0 })])[0]).toMatchObject({ amount: 30 });
  });

  it('drops a waived line', () => {
    expect(settleObligations([due('Gold', 40)], [paid({ as: 'waived', amount: 0 })])).toEqual([null]);
  });
});
