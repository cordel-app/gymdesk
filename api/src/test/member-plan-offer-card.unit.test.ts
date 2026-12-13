import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  adjustmentDurationNote, avatarInitials, beneficiariesReadOnly, initialPaymentDisplay, isReferenceSelection, membershipFeeItemPrice,
  referenceInitialPayment, referenceQuoteKey,
  membershipFeeItemUnits, memberCentersNote, optionalItemPrice, permanentBenefitStruckPrice,
  planCentersNote, planFeeScopeLabelKey,
  promotionAdjustments, type MemberPlanFirstCharge,
} from '../../../apps/member/src/lib/memberPlanCatalogue';

// #4200 — the Members App's Add Plan card: initials for an item with no picture,
// the struck-through Initial Payment, and the plan's access in the collapsed card.

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('avatarInitials()', () => {
  it('takes the first letter of the first two words', () => {
    expect(avatarInitials('Personal Training Pack')).toBe('PT');
    expect(avatarInitials('summer - promo')).toBe('SP');
  });
  it('takes up to two characters of a one-word name', () => {
    expect(avatarInitials('Locker')).toBe('LO');
    expect(avatarInitials('X')).toBe('X');
  });
  it('never returns more than two characters, nor an empty string', () => {
    expect(avatarInitials('Àlex Ñu Zeta').length).toBe(2);
    expect(avatarInitials('Àlex Ñu Zeta')).toBe('ÀÑ');
    expect(avatarInitials('')).toBe('?');
    expect(avatarInitials('  ')).toBe('?');
  });
});

describe('initialPaymentDisplay()', () => {
  it('shows only the original amount while nothing is selected', () => {
    expect(initialPaymentDisplay(40, 40, false)).toEqual({ value: 40, struck: null });
    expect(initialPaymentDisplay(40, undefined, false)).toEqual({ value: 40, struck: null });
  });
  it('strikes the original through beside the re-quote once a selection changed it', () => {
    expect(initialPaymentDisplay(40, 20, true)).toEqual({ value: 20, struck: 40 });
    expect(initialPaymentDisplay(40, 55, true)).toEqual({ value: 55, struck: 40 });
  });
  it('does not strike through a selection that leaves the amount unchanged', () => {
    expect(initialPaymentDisplay(40, 40, true)).toEqual({ value: 40, struck: null });
  });
  it('answers nothing without a quote', () => {
    expect(initialPaymentDisplay(null, null, true)).toBeNull();
  });
});

// #4330 — the original Initial Payment is a fixed reference; a selection only moves
// the member-adjusted amount beside it.
describe('fixed Initial Payment reference (#4330)', () => {
  it('keeps the original fixed while a Promotion or an optional Product changes the re-quote', () => {
    const original = 700;
    // Promotion applied (only the fee is eligible), then an optional added on top.
    expect(initialPaymentDisplay(original, 600, true)).toEqual({ value: 600, struck: 700 });
    expect(initialPaymentDisplay(original, 640, true)).toEqual({ value: 640, struck: 700 });
    // Promotion removed, optional kept: still struck against the same 700.
    expect(initialPaymentDisplay(original, 740, true)).toEqual({ value: 740, struck: 700 });
  });
  it('restores the original once every adjustment is removed, even with a stale re-quote on screen', () => {
    expect(initialPaymentDisplay(700, 640, false)).toEqual({ value: 700, struck: null });
  });
  it('a Promotion that changes no eligible line strikes nothing through', () => {
    expect(initialPaymentDisplay(700, 700, true)).toEqual({ value: 700, struck: null });
  });
  it('keys a per-member fee\'s reference by the members ticked, any other plan by one', () => {
    expect(referenceQuoteKey('per_member', 3)).toBe(3);
    expect(referenceQuoteKey('per_member', 0)).toBe(1);
    expect(referenceQuoteKey('per_family', 3)).toBe(1);
    expect(referenceQuoteKey(undefined, 2)).toBe(1);
  });
  it('reads the catalogue quote for one member and the stored unadjusted quote for more', () => {
    expect(referenceInitialPayment(200, { 3: 600 }, 1)).toBe(200);
    expect(referenceInitialPayment(200, { 3: 600 }, 3)).toBe(600);
    // Not read yet: no reference, so nothing is struck against the one-member quote.
    expect(referenceInitialPayment(200, {}, 2)).toBeUndefined();
    expect(initialPaymentDisplay(referenceInitialPayment(200, {}, 2), 380, true)).toEqual({ value: 380, struck: null });
  });
  it('treats only a selection with no optional and no Promotion as a reference quote', () => {
    expect(isReferenceSelection([], null)).toBe(true);
    expect(isReferenceSelection(['oneoff:4'], null)).toBe(false);
    expect(isReferenceSelection([], 9)).toBe(false);
  });
  it('the card passes the reference, never the latest re-quote, as the original', () => {
    const page = read('apps/member/src/app/[locale]/membership/page.tsx');
    expect(page).toMatch(/initialPaymentDisplay\(\s*referenceInitialPayment\(/);
  });
});

const family = [{ member_id: 1, name: 'Ana' }, { member_id: 2, name: 'Bo' }, { member_id: 3, name: 'Cy' }];

describe('beneficiariesReadOnly() (#4200 stage 2)', () => {
  it('is read-only for a member with no family to choose from', () => {
    expect(beneficiariesReadOnly('1', [family[0]])).toBe(true);
    expect(beneficiariesReadOnly('1', [])).toBe(true);
  });
  it('is read-only when the plan covers exactly the family (a family plan covers all)', () => {
    expect(beneficiariesReadOnly('family', family)).toBe(true);
    expect(beneficiariesReadOnly('2', family.slice(0, 2))).toBe(true);
  });
  it('lets the member choose otherwise', () => {
    expect(beneficiariesReadOnly('1', family)).toBe(false);
    expect(beneficiariesReadOnly('2', family)).toBe(false);
  });
});

describe('planCentersNote() (#4200 stage 2)', () => {
  const access = (over: object) => ({ mode: 'specific_centers', centers: [], online: false, default_center_name: null, ...over });
  it('words every access scope', () => {
    expect(planCentersNote(access({ mode: 'all_centers' }))?.key).toBe('membership.plan_centers_all');
    expect(planCentersNote(access({ mode: 'online' }))?.key).toBe('membership.plan_centers_online');
    expect(planCentersNote(access({ centers: ['North', 'South'] })))
      .toEqual({ key: 'membership.plan_centers_named', values: { names: 'North, South' } });
    expect(planCentersNote(access({ centers: ['North'], online: true }))?.key).toBe('membership.plan_centers_named_online');
  });
  it("never names a member's own default center: the plan-level scope only (#4272 stage 2)", () => {
    expect(planCentersNote(access({ mode: 'member_default_center', default_center_name: 'Downtown' })))
      .toEqual({ key: 'membership.plan_centers_default_other' });
    expect(planCentersNote(access({ mode: 'member_default_center' }))?.key).toBe('membership.plan_centers_default_other');
  });
  it('reads a Specific-centers plan with no center as no restriction, as the booking gate does (#4272 stage 3)', () => {
    expect(planCentersNote(access({}))?.key).toBe('membership.plan_centers_all');
    expect(memberCentersNote(access({}), { default_center_name: 'East' }, false)?.key).toBe('membership.plan_centers_all');
    expect(memberCentersNote(access({}), {}, true)?.key).toBe('membership.plan_centers_all');
  });
  it('answers nothing when there is no access to describe', () => {
    expect(planCentersNote(undefined)).toBeNull();
  });
});

describe('plan items describe benefits (#4255)', () => {
  const first = (over: Partial<MemberPlanFirstCharge>): MemberPlanFirstCharge =>
    ({ regular_price: 10, actual_charge: 10, proration: null, adjustments: [], ...over });
  it("prices the Membership Fee item at the server's total for every fee owed", () => {
    // The screenshot's case: two members at 30.00 each read 60.00, never one member's 30.00.
    expect(membershipFeeItemPrice({ price: 30, line_price: 60 })).toBe(60);
    expect(membershipFeeItemPrice({ price: 30, line_price: 30 })).toBe(30);
    // An older API reports no total: the one fee, never multiplied here.
    expect(membershipFeeItemPrice({ price: 30 })).toBe(30);
    expect(membershipFeeItemUnits({ units: 2 })).toBe(2);
    expect(membershipFeeItemUnits({})).toBe(1);
  });
  it('words whom the collapsed price is for', () => {
    expect(planFeeScopeLabelKey('per_member')).toBe('membership.plan_scope_member');
    expect(planFeeScopeLabelKey('per_family')).toBe('membership.plan_scope_family');
    expect(planFeeScopeLabelKey(undefined)).toBeNull();
  });
  it('shows an optional Product at its full price, struck only for a permanent benefit (#4272 stage 2)', () => {
    const p = (o: object = {}) => ({ action: null, value: null, original_line_price_incl_tax: 20, final_line_price_incl_tax: 20, first_charge: null, ...o }) as any;
    expect(optionalItemPrice(p())).toEqual({ price: 20, struck: null, benefit: null });
    expect(optionalItemPrice(p({ action: 'percentage_discount', value: 10, final_line_price_incl_tax: 18 })))
      .toEqual({ price: 18, struck: 20, benefit: { action: 'percentage_discount', value: 10 } });
    // A Promotion is temporary: never struck, and its prorated first charge is scaled back to the whole period.
    expect(optionalItemPrice(p({
      promotion_only: true, original_line_price_incl_tax: 10, final_line_price_incl_tax: 5,
      first_charge: { regular_price: 10, actual_charge: 5, proration: { prorated_days: 15, period_days: 30 }, adjustments: [] },
    }))).toEqual({ price: 20, struck: null, benefit: null });
    expect(optionalItemPrice(p({ original_line_price_incl_tax: null, final_line_price_incl_tax: 15 })).price).toBe(15);
  });
  it("words a Promotion's duration in its own unit, and nothing without one", () => {
    expect(adjustmentDurationNote({ count: 3, unit: 'month' })).toEqual({ key: 'membership.plan_adj_duration_month', values: { count: 3 } });
    expect(adjustmentDurationNote({ count: 2, unit: 'four_weeks' })?.key).toBe('membership.plan_adj_duration_four_weeks');
    expect(adjustmentDurationNote({ count: 0, unit: 'month' })).toBeNull();
    expect(adjustmentDurationNote({ count: 3, unit: 'session' })).toBeNull();
    expect(adjustmentDurationNote(null)).toBeNull();
  });
  it('lists each Promotion adjustment once, never a Plan benefit', () => {
    const p = { source: 'promotion' as const, name: 'Summer', action: 'percentage_discount', value: 50 };
    expect(promotionAdjustments(first({ adjustments: [p, p, { source: 'benefit', name: null, action: 'waive', value: null }] })))
      .toEqual([p]);
  });
});

describe('the Add Plan card (#4200)', () => {
  const card = read('apps/member/src/components/MemberPlanCatalogue.tsx');
  const page = read('apps/member/src/app/[locale]/membership/page.tsx');

  it('has one accessible chevron and puts every section behind it, in order', () => {
    expect(card).toContain('data-plan-expand');
    expect(card).toMatch(/aria-expanded=\{open\} aria-controls=\{detailsId\}/);
    const details = card.slice(card.indexOf('data-plan-details'));
    const order = ['data-plan-beneficiaries', 'data-plan-optionals', 'data-plan-promotions', '<PlanOverviewDuration', '<PlanOverviewProducts'];
    const at = order.map((m) => details.indexOf(m));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('shows Centers after the Included summary, chips below the picture, and no Final price line', () => {
    const top = card.slice(card.indexOf('export function MemberPlanOfferCard'), card.indexOf('data-plan-details'));
    expect(top.indexOf('data-plan-centers')).toBeGreaterThan(top.indexOf('item.includedLabel'));
    expect(top.indexOf('<PlanChips')).toBeGreaterThan(top.indexOf('data-plan-image'));
    expect(top).not.toContain('finalPrice');
    expect(top).not.toContain('data-plan-access');
  });

  it('draws no image column for a plan with no picture', () => {
    const top = card.slice(card.indexOf('export function MemberPlanOfferCard'), card.indexOf('data-plan-details'));
    expect(top).toMatch(/\{showImage && \(\s*<div style=\{styles\.offerImageCol\}>/);
    expect(top).not.toContain('offerImagePlaceholder');
  });

  it('separates the expanded sections by spacing, not rules', () => {
    const style = card.slice(card.indexOf('offerSection:'));
    expect(style.slice(0, style.indexOf('\n'))).not.toContain('borderTop');
  });

  it('puts the Membership Fee first among the included items, with no access on a Product', () => {
    expect(page).toContain('...(o.membership_fee ? [membershipFeeItem(plan, o)] : [])');
    const overview = read('apps/member/src/components/MemberPlanOverview.tsx');
    const rows = overview.slice(overview.indexOf('export function PlanOverviewProducts'), overview.indexOf('export function PlanOverviewTail'));
    expect(rows).not.toContain('requirement');
    expect(rows).not.toContain('finalLabel');
    expect(rows).not.toContain('data-plan-item-access');
  });

  it('re-quotes the plan with the applied Promotion and the ticked beneficiaries', () => {
    expect(page).toContain('promotion_id=${promotionId}');
    expect(page).toContain('beneficiaries=${count}');
  });

  it('shows no proration and no "Who is this plan for?" on the plan items (#4255)', () => {
    expect(page).not.toContain('prorationNote');
    expect(page).not.toContain('beneficiaries_title');
    expect(page).not.toContain('fee.price * units');
  });

  it('locale keys exist in en/es/ca', () => {
    for (const l of ['en', 'es', 'ca']) {
      const m = JSON.parse(read(`apps/member/locales/base/${l}.json`)).membership;
      for (const k of ['plan_chip_optionals', 'plan_chip_promotions', 'plan_beneficiaries_heading', 'plan_expand', 'plan_collapse',
        'plan_fee_item', 'plan_fee_family', 'plan_fee_for', 'plan_fee_for_each', 'plan_adj_benefit',
        'plan_adj_promotion', 'plan_adj_promotion_name', 'plan_adj_promotion_for', 'plan_adj_duration_week',
        'plan_adj_duration_four_weeks', 'plan_adj_duration_month', 'plan_adj_duration_year', 'plan_fee_access',
        'plan_scope_member', 'plan_scope_family', 'plan_centers_label', 'plan_centers_all', 'plan_centers_online',
        'plan_centers_default', 'plan_centers_named', 'plan_centers_named_online',
        'plan_centers_default_other', 'plan_beneficiary_access']) {
        expect(m[k]).toBeTruthy();
      }
      expect(m.beneficiaries_title).toBeUndefined();
      expect(m.plan_item_prorated).toBeUndefined();
    }
  });
});

describe('#4272 — permanent benefits and per-member centers', () => {
  const item = (o: Partial<Parameters<typeof permanentBenefitStruckPrice>[0]> = {}) => ({
    action: 'percentage_discount', original_line_price_incl_tax: 20, final_line_price_incl_tax: 15, ...o,
  });
  it("strikes the regular price through for the plan's own benefit", () => {
    expect(permanentBenefitStruckPrice(item())).toBe(20);
    expect(permanentBenefitStruckPrice(item({ action: 'waive', final_line_price_incl_tax: 0 }))).toBe(20);
  });
  it('never strikes a Promotion (temporary) or an item with no plan benefit', () => {
    expect(permanentBenefitStruckPrice(item({ promotion_only: true }))).toBeNull();
    expect(permanentBenefitStruckPrice(item({ action: null }))).toBeNull();
    expect(permanentBenefitStruckPrice(item({ action: 'no_benefit' }))).toBeNull();
    expect(permanentBenefitStruckPrice(item({ final_line_price_incl_tax: 20 }))).toBeNull();
    expect(permanentBenefitStruckPrice(item({ original_line_price_incl_tax: null }))).toBeNull();
  });

  const access = (o: Record<string, unknown>) => ({ mode: 'specific_centers', centers: [], online: false, default_center_name: null, ...o }) as any;
  it("names each member's own default center on a Default-center plan", () => {
    const a = access({ mode: 'member_default_center', default_center_name: 'North' });
    expect(memberCentersNote(a, { default_center_name: 'South' }, false))
      .toEqual({ key: 'membership.plan_centers_named', values: { names: 'South' } });
    expect(memberCentersNote(a, { default_center_name: null }, false)?.key).toBe('membership.plan_centers_default_other');
    expect(memberCentersNote(a, { default_center_name: null }, true)?.key).toBe('membership.plan_centers_default');
    // An older API reports no per-member center: the caller keeps the plan's own.
    expect(memberCentersNote(a, {}, true)?.values).toEqual({ names: 'North' });
    expect(memberCentersNote(a, {}, false)?.key).toBe('membership.plan_centers_default_other');
  });
  it('gives every member the plan-level centers on any other plan', () => {
    expect(memberCentersNote(access({ centers: ['North', 'South'] }), { default_center_name: 'East' }, false)?.values)
      .toEqual({ names: 'North, South' });
  });
  it('keeps member names and centers out of the Membership Fee and the card summary (#4272 stage 2)', () => {
    const page = read('apps/member/src/app/[locale]/membership/page.tsx');
    const fee = page.slice(page.indexOf('function membershipFeeItem('), page.indexOf('function membershipFeeItem(') + 2500);
    // #4329 — the fee's one note is its prepayment (`feePrepaymentNote()`), never a member or a center.
    const notes = fee.slice(fee.indexOf('notes:'), fee.indexOf('adjustments:'));
    expect(notes).toContain('feePrepaymentNote(');
    expect(notes).not.toMatch(/member|center|beneficiar/i);
    expect(page).not.toContain('centersByMember');
    expect(page).toContain("t('membership.plan_beneficiary_access'");
  });
});
