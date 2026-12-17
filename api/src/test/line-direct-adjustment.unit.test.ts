import { describe, expect, it } from 'vitest';
import {
  adjustmentBenefits,
  adjustmentInStoredBasis,
  applyDirectAdjustment,
  namesDirectAdjustment,
  parseDirectAdjustmentInput,
  RETIRED_DIRECT_DISCOUNT_ERROR,
  toDirectAdjustment,
} from '../domain/lineDirectAdjustment';
import { priceProductPurchase, type PricedPromotion } from '../domain/productPurchasePricing';
import { computeBillingSimulation, type SimulationAssignment } from '../domain/billingSimulation';
import { lineReasons } from '../domain/billingEventLines';

// #4339 stage 1 — a Product line's Direct Adjustment: five actions, % and Fixed Discount stack
// after the Promotions, Fixed Price and Waive win only when lower.

const promo = (id: number, action: string, value: number | null): PricedPromotion => ({
  promotion_id: id, promotion_name: `P${id}`, action, value, duration_cycles: null, stackable: true,
});

describe('parseDirectAdjustmentInput', () => {
  it('keeps what is stored when the request names nothing', () => {
    expect(parseDirectAdjustmentInput({ quantity: 2 })).toEqual({ keep: true });
  });

  it('clears on an explicit none', () => {
    for (const none of [null, '', 'no_adjustment']) {
      expect(parseDirectAdjustmentInput({ direct_adjustment_action: none })).toEqual({ keep: false, adjustment: null });
    }
  });

  it('reads each action, with a value only where it takes one', () => {
    expect(parseDirectAdjustmentInput({ direct_adjustment_action: 'waive', direct_adjustment_value: 5 }))
      .toEqual({ keep: false, adjustment: { action: 'waive', value: null } });
    expect(parseDirectAdjustmentInput({ direct_adjustment_action: 'percentage_discount', direct_adjustment_value: '12.5' }))
      .toEqual({ keep: false, adjustment: { action: 'percentage_discount', value: 12.5 } });
    expect(parseDirectAdjustmentInput({ direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 4.999 }))
      .toEqual({ keep: false, adjustment: { action: 'fixed_discount', value: 5 } });
    expect(parseDirectAdjustmentInput({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 0 }))
      .toEqual({ keep: false, adjustment: { action: 'fixed_price', value: 0 } });
  });

  it('refuses the retired direct_discount_percent rather than ignoring it (#4338/#4339 stage 3)', () => {
    expect(parseDirectAdjustmentInput({ direct_discount_percent: 10 }))
      .toEqual({ error: RETIRED_DIRECT_DISCOUNT_ERROR });
    expect(parseDirectAdjustmentInput({ direct_discount_percent: null }).error).toBeTruthy();
  });

  it('refuses anything else rather than coercing it', () => {
    for (const bad of [
      { direct_adjustment_action: 'bogus' },
      { direct_adjustment_action: 'fixed_price' },
      { direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 120 },
      { direct_adjustment_action: 'fixed_discount', direct_adjustment_value: -1 },
    ]) expect(parseDirectAdjustmentInput(bad).error).toBeTruthy();
  });

  it('tells a Members App body that names an adjustment', () => {
    expect(namesDirectAdjustment({ direct_adjustment_action: 'waive' })).toBe(true);
    expect(namesDirectAdjustment({ direct_discount_percent: 5 })).toBe(true);
    expect(namesDirectAdjustment({ direct_adjustment_action: 'no_adjustment' })).toBe(false);
    expect(namesDirectAdjustment({})).toBe(false);
  });
});

describe('toDirectAdjustment', () => {
  it('reads the stored pair only', () => {
    expect(toDirectAdjustment('percentage_discount', '15.00')).toEqual({ action: 'percentage_discount', value: 15 });
    expect(toDirectAdjustment(null, null)).toBeNull();
    expect(toDirectAdjustment('fixed_price', '9.90')).toEqual({ action: 'fixed_price', value: 9.9 });
  });
});

describe('applyDirectAdjustment', () => {
  it('stacks a percentage and a fixed discount, never below zero', () => {
    expect(applyDirectAdjustment(50, { action: 'percentage_discount', value: 10 })).toMatchObject({ amount: 45, amountOff: 5 });
    expect(applyDirectAdjustment(50, { action: 'fixed_discount', value: 10 }, 2)).toMatchObject({ amount: 30, amountOff: 20 });
    expect(applyDirectAdjustment(15, { action: 'fixed_discount', value: 10 }, 2)).toMatchObject({ amount: 0, amountOff: 15 });
  });

  it('takes the lower of a fixed price and the running price', () => {
    expect(applyDirectAdjustment(50, { action: 'fixed_price', value: 30 })).toMatchObject({ amount: 30, applied: true });
    expect(applyDirectAdjustment(25, { action: 'fixed_price', value: 30 })).toMatchObject({ amount: 25, applied: false });
    expect(applyDirectAdjustment(150, { action: 'fixed_price', value: 30 }, 3)).toMatchObject({ amount: 90 });
  });

  it('waives to zero', () => {
    expect(applyDirectAdjustment(50, { action: 'waive', value: null })).toMatchObject({ amount: 0, applied: true });
  });

  it('re-expresses an amount in a net-stored line basis, leaving a percentage alone', () => {
    // #4563: the typed VAT-inclusive figure is kept beside the net one, for the reason to print.
    expect(adjustmentInStoredBasis({ action: 'fixed_price', value: 121 }, 'exclusive', 21)).toEqual({ action: 'fixed_price', value: 100, gross_value: 121 });
    expect(adjustmentInStoredBasis({ action: 'fixed_price', value: 121 }, 'inclusive', 21)).toEqual({ action: 'fixed_price', value: 121 });
    expect(adjustmentInStoredBasis({ action: 'percentage_discount', value: 10 }, 'exclusive', 21)).toEqual({ action: 'percentage_discount', value: 10 });
  });
});

describe('priceProductPurchase with a Direct Adjustment', () => {
  it('stacks a Fixed Discount after the Promotions', () => {
    const r = priceProductPurchase({
      listPrice: 100, promotions: [promo(1, 'percentage_discount', 50)],
      directAdjustment: { action: 'fixed_discount', value: 10 },
    });
    expect(r).toMatchObject({ ok: true, price: {
      after_promotions: 50, final_price: 40, direct_discount_amount: 10,
      direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 10,
    } });
  });

  it('lets a Fixed Price win only when it is lower than the Promotions give', () => {
    const lower = priceProductPurchase({
      listPrice: 100, promotions: [promo(1, 'percentage_discount', 50)], directAdjustment: { action: 'fixed_price', value: 30 },
    });
    expect(lower.ok && lower.price.final_price).toBe(30);
    const higher = priceProductPurchase({
      listPrice: 100, promotions: [promo(1, 'percentage_discount', 50)], directAdjustment: { action: 'fixed_price', value: 70 },
    });
    expect(higher.ok && higher.price).toMatchObject({ final_price: 50, direct_discount_amount: null });
  });

  it('allows a free purchase through Waive or a Fixed Price of zero, never through a discount', () => {
    const waived = priceProductPurchase({ listPrice: 100, directAdjustment: { action: 'waive', value: null } });
    expect(waived.ok && waived.price.final_price).toBe(0);
    const zero = priceProductPurchase({ listPrice: 100, directAdjustment: { action: 'fixed_price', value: 0 } });
    expect(zero.ok && zero.price.final_price).toBe(0);
    expect(priceProductPurchase({ listPrice: 100, directAdjustment: { action: 'fixed_discount', value: 100 } }))
      .toEqual({ ok: false, refusal: 'final_price_not_positive' });
  });

  it('keeps an existing percentage meaning exactly what it did', () => {
    const r = priceProductPurchase({ listPrice: 121, directAdjustment: { action: 'percentage_discount', value: 10 } });
    expect(r).toMatchObject({ ok: true, price: { direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 10, direct_discount_amount: 12.1, final_price: 108.9 } });
  });
});

describe('a one-time line records its adjustment as a reason', () => {
  it('records what priced it, and nothing for an adjustment that changed nothing', () => {
    expect(lineReasons(adjustmentBenefits({ direct_adjustment: { action: 'fixed_price', value: 30 }, direct_discount_amount: 20 })))
      .toEqual([expect.objectContaining({ type: 'manual_adjustment', code: 'direct_fixed_price', action: 'fixed_price', value: 30 })]);
    expect(adjustmentBenefits({ direct_adjustment: { action: 'fixed_price', value: 70 }, direct_discount_amount: null })).toEqual([]);
    expect(lineReasons(adjustmentBenefits({ direct_adjustment: { action: 'waive', value: null }, direct_discount_amount: null })))
      .toEqual([expect.objectContaining({ code: 'direct_waive', action: 'waive' })]);
  });
});

describe('the engine applies a recurring line adjustment per period, after its Promotions', () => {
  const assignment = (adjustment: any, promotions: any[] = []): SimulationAssignment => ({
    userMembershipId: 1, planName: null, startsAt: '2027-01-01', endsAt: null, membershipFeePrice: null,
    recurringInterval: null, recurringUnit: null, planBenefits: [], promotions,
    personalFeeBenefit: { action: 'no_benefit', value: null },
    services: [{
      id: 7, productId: 3, name: 'Locker', billingFrequency: 'month', unitPrice: 40, quantity: 1,
      startsOn: '2027-01-01', endsOn: null, directAdjustment: adjustment,
    }],
  } as unknown as SimulationAssignment);
  const firstLine = (a: SimulationAssignment) => {
    const sim = computeBillingSimulation({ assignments: [a], today: '2027-01-01' } as any);
    const events = (sim as any).sections.flatMap((s: any) => s.events ?? s.occurrences ?? []);
    const lines = events.flatMap((e: any) => e.lines ?? []);
    return lines[0];
  };

  it('charges a Fixed Price below the list price, with its reason', () => {
    const line = firstLine(assignment({ action: 'fixed_price', value: 25 }));
    expect(line.actual_charge).toBe(25);
    expect(lineReasons(line.benefits)).toEqual([expect.objectContaining({ code: 'direct_fixed_price' })]);
  });

  it('stacks a Fixed Discount and waives on Waive', () => {
    expect(firstLine(assignment({ action: 'fixed_discount', value: 15 })).actual_charge).toBe(25);
    expect(firstLine(assignment({ action: 'waive', value: null })).actual_charge).toBe(0);
  });
});
