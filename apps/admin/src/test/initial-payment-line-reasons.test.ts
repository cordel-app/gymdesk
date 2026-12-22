// #3284 — the Initial Payment's Benefit / discount cell words every treatment the server classified.
import { describe, expect, it } from 'vitest';
import { discountEntries, futureStartNoteKey, initialPaymentLineAction, initialPaymentPrepayAction, waiveNeedsConfirmation } from '@/app/[locale]/members/productsWorkflowView';

const base = {
  name: 'Kit', quantity: 1, unit_price: 100, line_total: 100, discount: 28,
  promotion_name: null, treatment_action: 'percentage_discount', treatment_value: 20,
  tax_rate_percent: null, tax_amount: 0, amount: 72,
};

describe('discountEntries (#3284)', () => {
  it('words each reason with its type label, in order', () => {
    const entries = discountEntries({ ...base, reasons: [
      { type: 'discount', source: 'promotion', code: null, action: 'waive', value: null, name: 'November free' },
      { type: 'benefit', source: 'membership_plan', code: null, action: 'percentage_discount', value: 20, name: null },
      { type: 'manual_adjustment', source: 'personal', code: 'direct_discount', action: 'percentage_discount', value: 15, name: null },
    ] });
    expect(entries).toEqual([
      {
        key: 'checkout_reason_promotion', values: { name: 'November free' },
        parts: { benefit: { key: 'checkout_reason_promotion_benefit_free' }, duration: { key: 'checkout_reason_promotion_duration_once' } },
        typeKey: 'checkout_reason_type_discount', separator: ' ',
      },
      { key: 'checkout_discount_percent', values: { percent: 20 }, typeKey: 'checkout_reason_type_benefit', separator: ' ' },
      { key: 'checkout_reason_manual_percent', values: { percent: 15 }, typeKey: 'checkout_reason_type_manual_adjustment', separator: ': ' },
    ]);
  });

  it('a line with no reasons falls back to its single treatment, untyped; nothing taken off is empty', () => {
    expect(discountEntries(base)).toEqual([{ key: 'checkout_discount_percent', values: { percent: 20 }, typeKey: null, separator: ' ' }]);
    expect(discountEntries({ ...base, discount: 0, reasons: [] })).toEqual([]);
  });
});

describe('Pre-pay of a line that starts later (#4696)', () => {
  it('offers Pre-pay or its undo by the server\'s answer, and words the line by its state', () => {
    expect(initialPaymentPrepayAction({ line_key: 'a', prepayable: true })).toEqual({ kind: 'prepay', lineKey: 'a' });
    expect(initialPaymentPrepayAction({ line_key: 'a', prepaid: true, prepayable: false })).toEqual({ kind: 'revert-prepay', lineKey: 'a' });
    expect(initialPaymentPrepayAction({ line_key: 'a' })).toBeNull();
    const later = { effective_date: '2027-01-01', scheduled_amount: 960 };
    expect(futureStartNoteKey(later)).toBe('checkout_future_scheduled');
    expect(futureStartNoteKey({ ...later, prepaid: true })).toBe('checkout_future_prepaid');
    expect(futureStartNoteKey({ ...later, waived: true })).toBe('checkout_future_waived');
    expect(futureStartNoteKey({})).toBeNull();
  });
});

describe('Initial Payment waive (#3284 stage 2)', () => {
  it('labels the staff waive Initial payment, after the line\'s own reasons', () => {
    const entries = discountEntries({ ...base, amount: 0, discount: 100, reasons: [
      { type: 'benefit', source: 'membership_plan', code: null, action: 'percentage_discount', value: 20, name: null },
      { type: 'manual_adjustment', source: 'personal', code: 'initial_payment_waive', action: 'waive', value: null, name: null },
    ] });
    expect(entries.at(-1)).toEqual({ key: 'checkout_reason_initial_payment_waived', typeKey: 'checkout_reason_type_initial_payment', separator: ': ' });
  });

  it('picks Revert waive on a waived line, an enabled Waive on a waivable one, nothing otherwise (#3440)', () => {
    expect(initialPaymentLineAction({ line_key: 'a', waived: true, waivable: false })).toEqual({ kind: 'revert', lineKey: 'a' });
    expect(initialPaymentLineAction({ line_key: 'a', waived: false, waivable: true })).toEqual({ kind: 'waive', lineKey: 'a' });
    expect(initialPaymentLineAction({ line_key: null })).toBeNull();
  });

  it('renders no Waive and no refusal for a line the server says cannot be waived (#3440)', () => {
    // A €0.00 line (`nothing_to_waive`), the only line the server refuses since #3440 stage 2.
    expect(initialPaymentLineAction({ line_key: 'a', waived: false, waivable: false })).toBeNull();
    expect(initialPaymentLineAction({ line_key: 'a', waivable: false })).toBeNull();
  });

  it('confirms a Waive over 50 € first, never a smaller one or a Revert (#3440 stage 2)', () => {
    expect(waiveNeedsConfirmation('waive', 50.01)).toBe(true);
    expect(waiveNeedsConfirmation('waive', 50)).toBe(false);
    expect(waiveNeedsConfirmation('waive', 12)).toBe(false);
    expect(waiveNeedsConfirmation('revert', 80)).toBe(false);
  });
});
