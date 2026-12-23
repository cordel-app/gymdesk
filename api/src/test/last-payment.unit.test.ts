import { describe, expect, it } from 'vitest';
import { chargedItemsOf, type ChargedEvent, type ChargedLine } from '../domain/lastPayment';

// #4712 — which plan or Product a Billing Event charges for. An ambiguous line is nobody's:
// *View last payment* never opens another item's payment.

const line = (over: Partial<ChargedLine>): ChargedLine => ({
  kind: 'membership_fee', source: 'plan', productId: null, itemName: 'Gold', lineKey: null, scheduleId: 1, amount: 40, ...over,
});
const product = (over: Partial<ChargedLine> = {}) => line({ kind: 'product', source: 'product', productId: 9, itemName: 'Locker', ...over });
const event = (over: Partial<ChargedEvent>): ChargedEvent => ({
  id: 1, date: '2026-12-01', lines: [], plans: [{ assignmentId: 7, names: ['Gold'] }, { assignmentId: 8, names: ['Silver'] }],
  recurring: [], ...over,
});
const held = (lineRef: number, over = {}) => ({ lineRef, productId: 9, scheduleId: 1, startsOn: '2026-01-01', endsOn: null, ...over });
const charged = (over: Partial<ChargedEvent>) => {
  const r = chargedItemsOf(event(over));
  return { plans: [...r.assignments], lines: [...r.lineRefs] };
};

describe('chargedItemsOf', () => {
  it("reads an Initial Payment's recurring line from its key, and its plan by name, never by the key's number", () => {
    expect(charged({ lines: [line({ lineKey: 'fee:8:0', itemName: 'Gold' }), product({ lineKey: 'ref:70#2' }), product({ lineKey: 'purchase:5' })] }))
      .toEqual({ plans: [7], lines: [70] });
    expect(charged({ recurring: [held(70)], lines: [product({ lineKey: 'purchase:5' })] }).lines).toEqual([]);
  });

  it('tells two plans apart by the fee name, and is neither when both share it', () => {
    expect(charged({ lines: [line({ itemName: 'Silver' })] }).plans).toEqual([8]);
    expect(charged({ lines: [line({})], plans: [{ assignmentId: 7, names: ['Gold'] }, { assignmentId: 8, names: ['Gold'] }] }).plans).toEqual([]);
  });

  it("gives the version's only plan its lines even after a rename, and a plan's Product to no Product line", () => {
    const plans = [{ assignmentId: 7, names: ['Renamed'] }];
    expect(charged({ plans, lines: [line({})] }).plans).toEqual([7]);
    expect(charged({ plans, recurring: [held(70)], lines: [product({ source: 'plan' })] })).toEqual({ plans: [7], lines: [] });
  });

  it('gives a Product line to the lines charged that day, and to none when it cannot say which', () => {
    const two = [held(70), held(71)];
    expect(charged({ recurring: two, lines: [product(), product()] }).lines).toEqual([70, 71]);
    expect(charged({ recurring: two, lines: [product()] }).lines).toEqual([]);
    expect(charged({ recurring: [held(70), held(71, { startsOn: '2027-01-01' })], lines: [product()] }).lines).toEqual([70]);
    expect(charged({ recurring: [held(70), held(71, { scheduleId: 2 })], lines: [product({ scheduleId: 2 })] }).lines).toEqual([71]);
  });

  it('ignores a line that charged nothing', () => {
    expect(charged({ lines: [line({ lineKey: 'fee:7:0', amount: 0 }), product({ amount: 0 })], recurring: [held(70)] }))
      .toEqual({ plans: [], lines: [] });
  });
});
