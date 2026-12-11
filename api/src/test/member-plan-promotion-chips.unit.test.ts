import { describe, it, expect } from 'vitest';
import { planPromotionChips } from '../../../apps/member/src/lib/memberPlanCatalogue';

// #4273 — an Add Plan card's Promotion chips: the eligible count until one is
// applied, then one named chip per applied Promotion, never a merely eligible one.

const promotions = [
  { id: 1, name: 'Tres meses a 10€ y camiseta' },
  { id: 2, name: 'Summer offer' },
];

describe('planPromotionChips()', () => {
  it('shows the eligible count while nothing is applied', () => {
    expect(planPromotionChips(promotions, [])).toEqual({ kind: 'count', count: 2 });
  });

  it('replaces the count with the applied Promotion name', () => {
    expect(planPromotionChips(promotions, [1])).toEqual({ kind: 'applied', names: ['Tres meses a 10€ y camiseta'] });
  });

  it('names every applied Promotion, one each, and none that is only eligible', () => {
    expect(planPromotionChips([...promotions, { id: 3, name: 'Third' }], [2, 1]))
      .toEqual({ kind: 'applied', names: ['Tres meses a 10€ y camiseta', 'Summer offer'] });
  });

  it('ignores an applied id the plan no longer offers, falling back to the count', () => {
    expect(planPromotionChips(promotions, [99])).toEqual({ kind: 'count', count: 2 });
  });

  it('shows nothing for a plan with no eligible Promotion', () => {
    expect(planPromotionChips([], [])).toBeNull();
  });
});
