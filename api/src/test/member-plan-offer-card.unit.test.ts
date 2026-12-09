import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  avatarInitials, beneficiariesReadOnly, includedItemPrice, initialPaymentDisplay, planCentersNote,
  promotionAdjustments, prorationNote, type MemberPlanFirstCharge,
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
  it("names the member's own default center, the generic wording only without one", () => {
    expect(planCentersNote(access({ mode: 'member_default_center', default_center_name: 'Downtown' })))
      .toEqual({ key: 'membership.plan_centers_named', values: { names: 'Downtown' } });
    expect(planCentersNote(access({ mode: 'member_default_center' }))?.key).toBe('membership.plan_centers_default');
  });
  it('answers nothing for a plan naming no access', () => {
    expect(planCentersNote(access({}))).toBeNull();
    expect(planCentersNote(undefined)).toBeNull();
  });
});

describe('included item price, proration and promotions (#4200 stage 2)', () => {
  const first = (over: Partial<MemberPlanFirstCharge>): MemberPlanFirstCharge =>
    ({ regular_price: 10, actual_charge: 10, proration: null, adjustments: [], ...over });
  it("shows the plan's final price unless the first charge is prorated or promoted", () => {
    expect(includedItemPrice(10, null)).toBe(10);
    expect(includedItemPrice(10, first({ actual_charge: 0, adjustments: [{ source: 'benefit', name: null, action: 'waive', value: null }] }))).toBe(10);
    expect(includedItemPrice(10, first({ actual_charge: 7.42, proration: { prorated_days: 23, period_days: 31 } }))).toBe(7.42);
    expect(includedItemPrice(10, first({ actual_charge: 5, adjustments: [{ source: 'promotion', name: 'P', action: 'percentage_discount', value: 50 }] }))).toBe(5);
  });
  it('words the actual proration basis, and nothing for a full period', () => {
    expect(prorationNote(first({ proration: { prorated_days: 23, period_days: 31 } })))
      .toEqual({ key: 'membership.plan_item_prorated', values: { days: 23, total: 31 } });
    expect(prorationNote(first({ proration: { prorated_days: 31, period_days: 31 } }))).toBeNull();
    expect(prorationNote(first({}))).toBeNull();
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

  it('re-quotes the plan with the applied Promotion', () => {
    expect(page).toContain('promotion_id=${promotionId}');
  });

  it('locale keys exist in en/es/ca', () => {
    for (const l of ['en', 'es', 'ca']) {
      const m = JSON.parse(read(`apps/member/locales/base/${l}.json`)).membership;
      for (const k of ['plan_chip_optionals', 'plan_chip_promotions', 'plan_beneficiaries_heading', 'plan_expand', 'plan_collapse',
        'plan_fee_item', 'plan_fee_family', 'plan_fee_for', 'plan_fee_for_each', 'plan_item_prorated', 'plan_adj_benefit',
        'plan_adj_promotion', 'plan_adj_promotion_name', 'plan_centers_label', 'plan_centers_all', 'plan_centers_online',
        'plan_centers_default', 'plan_centers_named', 'plan_centers_named_online']) {
        expect(m[k]).toBeTruthy();
      }
    }
  });
});
