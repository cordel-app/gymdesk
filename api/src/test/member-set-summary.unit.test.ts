// #2496 stage 5 — the Members App's Summary and Save & Pay decide nothing about
// money: which action commits the Draft, what is contracted or cancelled and
// what a line was discounted by are all read off the server's review.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import {
  reviewFrequencyKey, reviewLineStruckPrice, reviewLineProration, reviewLineReasons, reviewLineAllReasons, summaryReasonText, reviewLineSessionAllowance, reviewSections,
  setCommitAction, setCommitErrorKey,
  type MemberSetReview, type MemberSetReviewItem, type MemberSetReviewLine,
} from '../../../apps/member/src/lib/memberProducts';

const item = (state: MemberSetReviewItem['state'], name = 'Locker'): MemberSetReviewItem => ({
  state, type: 'product', name, quantity: 1, billing_frequency: 'month', regular_price: 10,
  promotions: [], initial_amount: null, final_price: 10,
});

const review = (over: Partial<MemberSetReview> = {}): MemberSetReview => ({
  product_set_id: 7, status: 'in_cart', summary_items: [item('active', 'Old'), item('in_cart')],
  immediate_lines: [], amount_due: 10, payment_required: true, tax_total: 1.74, currency: 'EUR', error: null, ...over,
});

describe('reviewSections', () => {
  it('lists what the Draft adds as contracted and what it removes as cancelled, never what stays', () => {
    const r = review({ summary_items: [item('active', 'Kept'), item('in_cart', 'New'), item('cancelling', 'Gone')] });
    const { contracted, cancelled } = reviewSections(r);
    expect(contracted.map((i) => i.name)).toEqual(['New']);
    expect(cancelled.map((i) => i.name)).toEqual(['Gone']);
    expect(reviewSections(null)).toEqual({ contracted: [], cancelled: [] });
  });
});

describe('setCommitAction', () => {
  it('is Save & Pay while something is owed today and the free activation when nothing is', () => {
    expect(setCommitAction(review())).toBe('save_and_pay');
    expect(setCommitAction(review({ amount_due: 0, payment_required: false }))).toBe('activate');
  });
  it('offers nothing when the amount is unknown, the version is not a Draft, or nothing changes', () => {
    expect(setCommitAction(review({ amount_due: null, error: 'amount_unavailable' }))).toBeNull();
    expect(setCommitAction(review({ error: 'edit_locked' }))).toBeNull();
    expect(setCommitAction(review({ status: 'pending_payment' }))).toBeNull();
    expect(setCommitAction(review({ summary_items: [item('active')] }))).toBeNull();
    expect(setCommitAction(null)).toBeNull();
  });
});

describe('reviewLineStruckPrice (#4371)', () => {
  it("is the line's regular price minus its charge, and null when nothing was taken off", () => {
    const line = { item_name: 'Locker', quantity: 2, amount: 15, regular_unit_price: 20, promotion_name: 'Half',
      treatment_action: null, treatment_value: null, tax_rate_percent: 21, amount_excl_tax: 12.4 };
    expect(reviewLineStruckPrice(line)).toBe(20);
    expect(reviewLineStruckPrice({ ...line, amount: 20 })).toBeNull();
    expect(reviewLineStruckPrice({ ...line, regular_unit_price: null })).toBeNull();
  });
});

describe('reviewFrequencyKey', () => {
  it("reads a Product's frequency and a plan's cadence through the one frequency map", () => {
    expect(reviewFrequencyKey('month')).toBe('membership.frequency.month');
    expect(reviewFrequencyKey('1_month')).toBe('membership.frequency.month');
    expect(reviewFrequencyKey('4_week')).toBe('membership.frequency.four_weeks');
    expect(reviewFrequencyKey('once')).toBeNull();
    expect(reviewFrequencyKey('2_month')).toBeNull();
    expect(reviewFrequencyKey(null)).toBeNull();
  });
});

describe('setCommitErrorKey', () => {
  it('names the refusal, tells a stale screen to look again, and falls back to the generic key', () => {
    expect(setCommitErrorKey('draft_expired')).toBe('membership.draft_error_expired');
    expect(setCommitErrorKey('edit_locked')).toBe('membership.draft_error_locked');
    expect(setCommitErrorKey('nothing_to_pay')).toBe('membership.summary_error_changed');
    expect(setCommitErrorKey('payment_required')).toBe('membership.summary_error_changed');
    expect(setCommitErrorKey('whatever')).toBe('membership.summary_error_generic');
  });
});

// #3434 — the Initial Payment's lines are structured: Product, Quantity, each Benefit / Discount
// on its own row and the VAT-inclusive amount, all read off the server's line and its reasons.
const line = (over: Partial<MemberSetReviewLine> = {}): MemberSetReviewLine => ({
  item_name: 'Locker Rental', quantity: 1, amount: 15, regular_unit_price: 15, promotion_name: null,
  treatment_action: null, treatment_value: null, tax_rate_percent: 21, amount_excl_tax: 12.4, ...over,
});

describe('reviewLineReasons (#3434)', () => {
  it("states the reported Locker Rental: its Promotion's name and its 50%, beside the proration and the discount", () => {
    const l = line({
      quantity: 2, amount: 3, regular_unit_price: 30, prorated_days: 6, period_days: 30,
      promotion_name: 'Todos los productos al 50%', treatment_action: 'percentage_discount', treatment_value: 50,
      reasons: [{ type: 'discount', source: 'promotion', code: null, action: 'percentage_discount', value: 50, name: 'Todos los productos al 50%' }],
    });
    expect(reviewLineReasons(l)).toEqual([
      {
        typeKey: 'membership.summary_reason_type_discount', key: 'membership.summary_reason_promotion', values: { name: 'Todos los productos al 50%' },
        parts: { benefit: { key: 'membership.summary_reason_promotion_benefit_percent', values: { percent: 50 } }, duration: { key: 'membership.summary_reason_duration_once' } },
        percent: null,
      },
    ]);
    expect(reviewLineProration(l)).toEqual({ days: 6, period: 30 });
    expect(reviewLineStruckPrice(l)).toBe(30);
  });

  it('reads a Promotion with its duration, a Plan benefit, a Direct Discount and the staff waive each as its own entry', () => {
    const l = line({ reasons: [
      { type: 'benefit', source: 'membership_plan', code: null, action: 'waive', value: null, name: null },
      { type: 'discount', source: 'promotion', code: null, action: 'percentage_discount', value: 50, name: 'Spring', duration: { count: 3, unit: 'month' } },
      { type: 'manual_adjustment', source: 'personal', code: 'direct_discount', action: 'percentage_discount', value: 10, name: null },
      { type: 'manual_adjustment', source: 'personal', code: 'initial_payment_waive', action: 'waive', value: null, name: null },
    ] });
    expect(reviewLineReasons(l)).toEqual([
      { typeKey: 'membership.summary_reason_type_benefit', key: 'membership.summary_reason_waive', percent: null },
      {
        typeKey: 'membership.summary_reason_type_discount', key: 'membership.summary_reason_promotion', values: { name: 'Spring' },
        parts: { benefit: { key: 'membership.summary_reason_promotion_benefit_percent', values: { percent: 50 } }, duration: { key: 'membership.summary_reason_duration_month', values: { count: 3 } } },
        percent: null,
      },
      { typeKey: 'membership.summary_reason_type_manual_adjustment', key: 'membership.summary_reason_manual_percent', values: { percent: 10 }, percent: null },
      { typeKey: 'membership.summary_reason_type_initial_payment', key: 'membership.summary_reason_waive', percent: null },
    ]);
  });

  it('keeps each line its own reasons, and a line with no Benefit / Discount has none', () => {
    const lines = [
      line({ item_name: 'Locker Rental', reasons: [{ type: 'discount', source: 'promotion', code: null, action: 'percentage_discount', value: 50, name: 'Half' }] }),
      line({ item_name: 'Towel', reasons: [] }),
    ];
    expect(lines.map((l) => reviewLineReasons(l).map((r) => r.values?.name))).toEqual([['Half'], []]);
    expect(reviewLineStruckPrice(lines[1])).toBeNull();
  });

  it("falls back to the line's single treatment when the server sent no reasons", () => {
    expect(reviewLineReasons(line({ promotion_name: 'Half', treatment_action: 'percentage_discount', treatment_value: 50 })))
      .toEqual([{ typeKey: 'membership.summary_reason_type_discount', text: 'Half', percent: 50 }]);
    expect(reviewLineReasons(line({ treatment_action: 'waive' })))
      .toEqual([{ typeKey: 'membership.summary_reason_type_benefit', key: 'membership.summary_reason_waive', percent: null }]);
    expect(reviewLineReasons(line())).toEqual([]);
  });

  it('every key the Summary can resolve exists in the three Members App locales', () => {
    const keys = [
      'summary_col_product', 'summary_col_amount', 'summary_line_quantity', 'summary_reason_off', 'summary_total',
      'summary_reason_type_benefit', 'summary_reason_type_discount', 'summary_reason_type_manual_adjustment',
      'summary_reason_type_initial_payment', 'summary_reason_duration_week', 'summary_reason_duration_four_weeks',
      'summary_reason_duration_month', 'summary_reason_duration_year', 'summary_reason_waive', 'summary_reason_percent',
      'summary_reason_manual_waive', 'summary_reason_manual_percent', 'summary_reason_manual_fixed_discount',
      'summary_reason_manual_fixed_price', 'summary_reason_manual_fixed_discount_plain', 'summary_reason_manual_fixed_price_plain',
      'summary_reason_discount', 'summary_reason_duration_once', 'summary_reason_promotion',
      'summary_reason_promotion_benefit_free', 'summary_reason_promotion_benefit_percent', 'summary_reason_promotion_benefit_fixed_discount',
      'summary_reason_promotion_benefit_fixed_price', 'summary_reason_promotion_benefit_discount', 'summary_reason_type_proration',
      'summary_reason_proration',
    ];
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../../apps/member/locales/base/${locale}.json`), 'utf8'));
      for (const k of keys) expect(typeof messages.membership[k], `${locale}: membership.${k}`).toBe('string');
    }
  });
});

// #4371 — the issue's two examples, rendered in the active language: no monetary Discount line,
// the regular price struck through beside the amount due, every applicable reason on its own row.
describe('Initial Payment reasons (#4371)', () => {
  const words = (locale: string) => {
    const messages = JSON.parse(readFileSync(join(__dirname, `../../../apps/member/locales/base/${locale}.json`), 'utf8'));
    return (key: string, values?: Record<string, string | number>) =>
      String(new IntlMessageFormat(messages.membership[key.replace(/^membership\./, '')], locale).format(values));
  };
  const rows = (l: MemberSetReviewLine, locale = 'en') => {
    const t = words(locale);
    return reviewLineAllReasons(l).map((r) => `${t(r.typeKey)}: ${summaryReasonText(r, t)}`);
  };

  it('a waived Registration Fee: €100.00 struck beside €0.00, the Promotion with Free (once) and the Benefit', () => {
    const l = line({
      item_name: 'Registration Fee', amount: 0, regular_unit_price: 100,
      reasons: [
        { type: 'discount', source: 'promotion', code: null, action: 'waive', value: null, name: 'Promoción Camiseta + matricula gratis' },
        { type: 'benefit', source: 'membership_plan', code: null, action: 'waive', value: null, name: null },
      ],
    });
    expect(reviewLineStruckPrice(l)).toBe(100);
    expect(rows(l)).toEqual(['Promotion: Promoción Camiseta + matricula gratis — Free (once)', 'Benefit: waived']);
    expect(rows(l, 'es')[0]).toBe('Promoción: Promoción Camiseta + matricula gratis — Gratis (una vez)');
    expect(rows(l, 'ca')[0]).toBe('Promoció: Promoción Camiseta + matricula gratis — Gratuït (un cop)');
  });

  it('a prorated Membership Fee: €100.00 struck beside €61.29 and Proration as its only reason', () => {
    const l = line({ item_name: 'Membership Fee', amount: 61.29, regular_unit_price: 100, prorated_days: 19, period_days: 31, reasons: [] });
    expect(reviewLineStruckPrice(l)).toBe(100);
    expect(rows(l)).toEqual(['Proration: 19 of 31 days']);
  });

  it('a Promotion and a proration on one line are both listed, the Promotion with its duration', () => {
    const l = line({
      amount: 30.65, regular_unit_price: 100, prorated_days: 19, period_days: 31,
      reasons: [{ type: 'discount', source: 'promotion', code: null, action: 'percentage_discount', value: 50, name: 'Half', duration: { count: 3, unit: 'month' } }],
    });
    expect(rows(l)).toEqual(['Promotion: Half — 50% discount (3 months)', 'Proration: 19 of 31 days']);
  });

  it('a line charged at its regular price shows no strike and no reason', () => {
    const l = line({ reasons: [] });
    expect(reviewLineStruckPrice(l)).toBeNull();
    expect(reviewLineAllReasons(l)).toEqual([]);
  });

  it('the Summary no longer spells a monetary Discount line', () => {
    const src = readFileSync(join(__dirname, '../../../apps/member/src/components/CartSummary.tsx'), 'utf8');
    expect(src).not.toMatch(/summary_line_discount/);
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../../apps/member/locales/base/${locale}.json`), 'utf8'));
      expect(messages.membership.summary_line_discount).toBeUndefined();
    }
  });

  // #4436 — the original price is shown once per item: struck through beside the amount due,
  // never repeated as a "Regular price" line under the item's name.
  it('the Summary no longer repeats the regular price under an item', () => {
    const src = readFileSync(join(__dirname, '../../../apps/member/src/components/CartSummary.tsx'), 'utf8');
    expect(src).not.toMatch(/summary_line_regular/);
    expect(src).toMatch(/data-summary-line-regular/);
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../../apps/member/locales/base/${locale}.json`), 'utf8'));
      expect(messages.membership.summary_line_regular).toBeUndefined();
    }
  });
});

// #3645 — the Members App explains an aggregated Session Benefit quantity from the server's breakdown.
describe('reviewLineSessionAllowance (#3645)', () => {
  const session_allowance = { per_renewal: 1, renewals: 5, frequency: 'week', cadence: { interval: 1, unit: 'month' } };
  it('names the Frequency and the billing period beside the actual quantity', () => {
    expect(reviewLineSessionAllowance(line({ quantity: 5, session_allowance }))).toEqual({
      frequencyKey: 'membership.summary_allowance_frequency_week',
      periodKey: 'membership.summary_allowance_period_month',
      quantity: 5, perRenewal: 1,
    });
  });
  it('says nothing without a breakdown, when the quantity disagrees, or for a cadence it cannot word', () => {
    expect(reviewLineSessionAllowance(line({ quantity: 5 }))).toBeNull();
    expect(reviewLineSessionAllowance(line({ quantity: 4, session_allowance }))).toBeNull();
    expect(reviewLineSessionAllowance(line({ quantity: 5, session_allowance: { ...session_allowance, cadence: { interval: 2, unit: 'month' } } }))).toBeNull();
  });
  it('has every key it can answer in the three Members App locales', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const m = JSON.parse(readFileSync(join(__dirname, '../../../apps/member/locales/base', `${loc}.json`), 'utf8')).membership;
      for (const k of ['summary_line_allowance',
        ...['week', 'four_weeks', 'month', 'year'].flatMap((f) => [`summary_allowance_frequency_${f}`, `summary_allowance_period_${f}`])]) {
        expect(typeof m[k], `${loc} ${k}`).toBe('string');
      }
    }
  });
});
