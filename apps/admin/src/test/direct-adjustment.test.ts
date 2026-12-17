// #4338 / #4339 stage 2 — the Admin's Direct Adjustment: which options exist, when the Adjustment
// Value is enabled, how a stored pair reads and what a save sends (the API stays the authority).
import { describe, expect, it } from 'vitest';
import {
  DIRECT_ADJUSTMENT_CHOICES, feeBenefitRequest, adjustmentDraftFrom, adjustmentOptionKey, adjustmentRequestFields, adjustmentTakesValue,
  adjustmentValueText, feeAdjustmentDraft, feeAdjustmentPayload, feeMemberAdjustmentDraft, feeMemberAdjustmentsPayload,
  isValidAdjustmentDraft, withAdjustmentAction,
} from '@/lib/directAdjustment';
import { feeRowAdjustment, membershipFeeRowSlots } from '@/lib/membershipFeeRows';
import { discountEntries, reasonDetailText } from '@/app/[locale]/members/productsWorkflowView';
import { DEFAULT_GYM_FORMAT, formatGymAmount } from '@/lib/gymFormat';
import { IntlMessageFormat } from 'intl-messageformat';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';

const money = (n: number) => `${n.toFixed(2)}€`;

describe('the selector (§ options)', () => {
  it('offers —, Waive, % Discount, Fixed Discount and Fixed Price, in that order', () => {
    expect(DIRECT_ADJUSTMENT_CHOICES).toEqual(['', 'waive', 'percentage_discount', 'fixed_discount', 'fixed_price']);
  });

  it('enables Adjustment Value only for %, Fixed Discount and Fixed Price', () => {
    expect(DIRECT_ADJUSTMENT_CHOICES.filter(adjustmentTakesValue)).toEqual(['percentage_discount', 'fixed_discount', 'fixed_price']);
  });

  it('drops the value when the new action takes none, and keeps it otherwise', () => {
    expect(withAdjustmentAction({ action: 'fixed_price', value: '30' }, 'waive')).toEqual({ action: 'waive', value: '' });
    expect(withAdjustmentAction({ action: 'fixed_price', value: '30' }, 'fixed_discount')).toEqual({ action: 'fixed_discount', value: '30' });
    expect(withAdjustmentAction({ action: 'waive', value: '' }, '')).toEqual({ action: '', value: '' });
  });

  it('has a label for every option in every locale and namespace that draws one', () => {
    for (const loc of [en, es, ca] as any[]) {
      for (const ns of ['assigned_plans_page', 'members']) {
        for (const c of DIRECT_ADJUSTMENT_CHOICES) expect(loc[ns][adjustmentOptionKey(c)]).toBeTruthy();
      }
      expect(loc.assigned_plans_page.col_direct_adjustment).toBeTruthy();
      expect(loc.assigned_plans_page.col_adjustment_value).toBeTruthy();
      expect(loc.members.purchase_col_direct_adjustment).toBeTruthy();
      expect(loc.members.purchase_col_adjustment_value).toBeTruthy();
    }
    expect(en.assigned_plans_page.col_adjustment_value).toBe('Adjustment Value');
  });
});

describe('reading and sending a pair', () => {
  it('reads the stored pair and none', () => {
    expect(adjustmentDraftFrom('fixed_discount', '5.00')).toEqual({ action: 'fixed_discount', value: '5' });
    expect(adjustmentDraftFrom('no_adjustment', null)).toEqual({ action: '', value: '' });
    expect(adjustmentDraftFrom(null, null)).toEqual({ action: '', value: '' });
    expect(adjustmentDraftFrom('waive', '3')).toEqual({ action: 'waive', value: '' });
  });

  it('validates a percentage 0..100 and an amount of 0 or more', () => {
    expect(isValidAdjustmentDraft({ action: '', value: '' })).toBe(true);
    expect(isValidAdjustmentDraft({ action: 'waive', value: '' })).toBe(true);
    expect(isValidAdjustmentDraft({ action: 'percentage_discount', value: '100' })).toBe(true);
    expect(isValidAdjustmentDraft({ action: 'percentage_discount', value: '101' })).toBe(false);
    expect(isValidAdjustmentDraft({ action: 'fixed_price', value: '0' })).toBe(true);
    expect(isValidAdjustmentDraft({ action: 'fixed_discount', value: '-1' })).toBe(false);
    expect(isValidAdjustmentDraft({ action: 'fixed_discount', value: '' })).toBe(false);
  });

  it('sends the pair, none as no_adjustment', () => {
    expect(adjustmentRequestFields({ action: 'fixed_price', value: '30' })).toEqual({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 30 });
    expect(adjustmentRequestFields({ action: 'waive', value: '' })).toEqual({ direct_adjustment_action: 'waive', direct_adjustment_value: null });
    expect(adjustmentRequestFields({ action: '', value: '' })).toEqual({ direct_adjustment_action: 'no_adjustment', direct_adjustment_value: null });
  });

  it('words the value as a percentage or an amount, and nothing for none or Waive', () => {
    expect(adjustmentValueText({ action: 'percentage_discount', value: '10' }, money)).toBe('10%');
    expect(adjustmentValueText({ action: 'fixed_price', value: '30' }, money)).toBe('30.00€');
    expect(adjustmentValueText({ action: 'waive', value: '' }, money)).toBeNull();
    expect(adjustmentValueText({ action: '', value: '' }, money)).toBeNull();
  });
});

describe('the Membership Fee', () => {
  it('maps the shared benefit both ways', () => {
    expect(feeAdjustmentDraft({ action: 'no_benefit', value: null })).toEqual({ action: '', value: '' });
    expect(feeAdjustmentDraft({ action: 'fixed_price', value: 25 })).toEqual({ action: 'fixed_price', value: '25' });
    expect(feeAdjustmentPayload({ action: '', value: '' })).toEqual({ action: 'no_benefit', value: null });
    expect(feeAdjustmentPayload({ action: 'waive', value: '' })).toEqual({ action: 'waive', value: null });
    expect(feeAdjustmentPayload({ action: 'percentage_discount', value: '10' })).toEqual({ action: 'percentage_discount', value: 10 });
  });

  it('reads a per-member row: NULL follows the shared benefit, no_adjustment is none', () => {
    expect(feeMemberAdjustmentDraft(null, null)).toBeNull();
    expect(feeMemberAdjustmentDraft('no_adjustment', null)).toEqual({ action: '', value: '' });
    expect(feeMemberAdjustmentDraft('fixed_discount', '4')).toEqual({ action: 'fixed_discount', value: '4' });
    const slots = membershipFeeRowSlots('per_member', [
      { member_id: 1, name: 'Ana', fee_direct_adjustment_action: null },
      { member_id: 2, name: 'Bo', fee_direct_adjustment_action: 'waive' },
    ]);
    const shared = { action: 'percentage_discount' as const, value: '10' };
    expect(slots.map((s) => feeRowAdjustment(s, shared))).toEqual([shared, { action: 'waive', value: '' }]);
  });

  it('sends only the per-member rows staff changed', () => {
    const rows = [{ member_id: 1 }, { member_id: 2 }];
    const initial = [{ action: '' as const, value: '' }, { action: 'waive' as const, value: '' }];
    expect(feeMemberAdjustmentsPayload(rows, initial, initial)).toEqual([]);
    expect(feeMemberAdjustmentsPayload(rows, initial, [{ action: 'fixed_price', value: '20' }, initial[1]])).toEqual([
      { member_id: 1, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 20 },
    ]);
    expect(feeMemberAdjustmentsPayload([{ member_id: null }], initial, initial)).toBeNull();
  });
});

describe('Billing Event line reasons', () => {
  const line = (reasons: any[]) => ({ discount: 0, promotion_name: null, treatment_action: null, treatment_value: null, reasons } as any);
  const r = (code: string, action: string, value: number | null, gross_value?: number) =>
    ({ type: 'manual_adjustment', source: 'personal', code, action, value, name: null, ...(gross_value != null ? { gross_value } : {}) });
  const words = (reasons: any[], messages: any, locale: string) => discountEntries(line(reasons)).map((e) =>
    `${messages.members[e.typeKey!]}${e.separator}${reasonDetailText(e,
      (k, v) => String(new IntlMessageFormat(messages.members[k], locale).format(v)),
      (n) => formatGymAmount(n, { ...DEFAULT_GYM_FORMAT, number_format: locale === 'en' ? 'dot_decimal' : 'comma_decimal' }))}`);

  // #4563 — every supported type names itself and its figure under Manual adjustment.
  it('states each manual adjustment type with its value', () => {
    const reasons = [
      r('direct_waive', 'waive', null),
      r('direct_discount', 'percentage_discount', 10),
      r('direct_fixed_discount', 'fixed_discount', 8.26, 10),
      r('direct_fixed_price', 'fixed_price', 20.66, 25),
    ];
    expect(words(reasons, en, 'en')).toEqual([
      'Manual adjustment: Waive',
      'Manual adjustment: 10% discount',
      'Manual adjustment: 10.00 € fixed discount',
      'Manual adjustment: Fixed price 25.00 €',
    ]);
    expect(words(reasons, es, 'es')).toEqual([
      'Ajuste manual: Exención',
      'Ajuste manual: 10% de descuento',
      'Ajuste manual: Descuento fijo de 10,00 €',
      'Ajuste manual: Precio fijo 25,00 €',
    ]);
    expect(words(reasons, ca, 'ca')).toEqual([
      'Ajust manual: Exempció',
      'Ajust manual: 10% de descompte',
      'Ajust manual: Descompte fix de 10,00 €',
      'Ajust manual: Preu fix 25,00 €',
    ]);
  });

  it('prints the typed VAT-inclusive figure, not the net basis the engine priced with', () => {
    expect(discountEntries(line([r('direct_fixed_discount', 'fixed_discount', 8.26, 10)]))[0].amounts).toEqual({ amount: 10 });
  });

  it('the Personal Fee Benefit reads the same way; a reason stored without its figure reads its type alone', () => {
    expect(words([r('personal_fee_benefit', 'fixed_price', 20, 20)], en, 'en')).toEqual(['Manual adjustment: Fixed price 20.00 €']);
    expect(words([r('direct_fixed_discount', 'fixed_discount', 5)], en, 'en')).toEqual(['Manual adjustment: Fixed discount']);
    expect(words([r('direct_fixed_price', 'fixed_price', 30)], en, 'en')).toEqual(['Manual adjustment: Fixed price']);
  });
});

// #4435 — Save and the live Final Price preview send one body, decided by `feeBenefitRequest()`.
describe('feeBenefitRequest', () => {
  const none = { action: '' as const, value: '' };
  it('sends the shared benefit for a per-family fee row', () => {
    expect(feeBenefitRequest([{ member_id: null }], [none], [{ action: 'percentage_discount', value: '20' }], none))
      .toEqual({ action: 'percentage_discount', value: 20 });
    expect(feeBenefitRequest([{ member_id: null }], [none], [{ action: 'fixed_discount', value: '5' }], none))
      .toEqual({ action: 'fixed_discount', value: 5 });
    expect(feeBenefitRequest([{ member_id: null }], [none], [none], none)).toEqual({ action: 'no_benefit', value: null });
  });
  it('sends only the changed rows of a per-member fee, and unchanged when none changed', () => {
    const rows = [{ member_id: 1 }, { member_id: 2 }];
    expect(feeBenefitRequest(rows, [none, none], [none, none], none)).toBe('unchanged');
    expect(feeBenefitRequest(rows, [none, none], [none, { action: 'fixed_price', value: '20' }], none)).toEqual({
      member_adjustments: [{ member_id: 2, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 20 }],
    });
  });
  it('sends nothing while a value is invalid', () => {
    expect(feeBenefitRequest([{ member_id: null }], [none], [{ action: 'percentage_discount', value: '' }], none)).toBe('invalid');
    expect(feeBenefitRequest([{ member_id: null }], [none], [{ action: 'percentage_discount', value: '120' }], none)).toBe('invalid');
  });
});
