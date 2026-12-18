import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  offerFromLine, offerViewRow, optionalToggleEnabled, sortPlanSectionRows, withOptionalProduct, withoutOptionalProduct,
  type OptionalPlanOffer,
} from '../components/assignedPlan/optionalProducts';
import type { ProductBenefitRow } from '../lib/benefitEditing';
import type { AssignedPlanSnapshotBenefit } from '../components/assignedPlan/types';

// #4158 — Optional Products of an Assigned Plan are toggles, never removed from the card.

const offer: OptionalPlanOffer = {
  product_id: 7, quantity: 2, product_name: 'Locker', product_type: 'locker', product_billing_frequency: 'month',
  action: 'percentage_discount', value: 10, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 5,
  original_price_incl_tax: 12, original_line_price_incl_tax: 24,
};
const row = (id: number, mandatory: boolean, member?: number) => ({
  product_id: id, quantity: 1, mandatory, ...(member != null && { assigned_member_id: member }),
} as ProductBenefitRow);

describe('Optional Product toggles (#4158)', () => {
  it('draws an offer as not included, at a Final Price of €0.00', () => {
    const r = offerViewRow(offer);
    expect(r.mandatory).toBe(false);
    expect(r.final_price_incl_tax).toBe(0);
    expect(r.final_line_price_incl_tax).toBe(0);
    expect(r.original_price_incl_tax).toBe(12);
  });

  it('turning one on sends the Plan line, Optional, beside the stored lines', () => {
    const next = withOptionalProduct([row(1, true)], offer);
    expect(next.map((r) => r.product_id)).toEqual([1, 7]);
    expect(next[1]).toMatchObject({ quantity: 2, action: 'percentage_discount', value: 10, mandatory: false, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 5 });
    expect(withOptionalProduct(next, offer)).toBe(next);
  });

  it('turning one off removes every line of that Optional Product and no Mandatory line', () => {
    const drafts = [row(1, true), row(7, false, 10), row(7, false, 11), row(8, false)];
    expect(withoutOptionalProduct(drafts, 7).map((r) => r.product_id)).toEqual([1, 8]);
    expect(withoutOptionalProduct(drafts, 1)).toHaveLength(4);
  });

  // #4606: turning a held Optional line off is a draft until Save, so its row stays on the card,
  // off, and turning it back on restores the same line the assignment holds.
  it('keeps a held line turned off as an offer that turns it back on unchanged', () => {
    const line = {
      id: 31, product_id: 9, quantity: 3, item_name: 'Towel', item_type: 'service', item_billing_frequency: 'month',
      action: 'no_benefit', value: null, frequency: null, mandatory: false,
      original_price_incl_tax: 4, original_line_price_incl_tax: 12, image_url: null, image_thumbnail_url: null,
    } as unknown as AssignedPlanSnapshotBenefit;
    const draft = { product_id: 9, quantity: 3, mandatory: false, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: '15' } as ProductBenefitRow;
    const back = offerFromLine(line, draft);
    expect(offerViewRow(back)).toMatchObject({ product_id: 9, final_price_incl_tax: 0, original_price_incl_tax: 4 });
    expect(withOptionalProduct([], back)[0]).toMatchObject({
      product_id: 9, quantity: 3, mandatory: false, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 15,
    });
  });

  // #4606: the toggle edits the card's draft, so it is a control throughout Edit mode on a Draft.
  it('is a control only in Edit mode on a Draft, while nothing is being saved', () => {
    const base = { cardEditing: true, canWrite: true, planStatus: 'in_cart', saving: false };
    expect(optionalToggleEnabled(base)).toBe(true);
    expect(optionalToggleEnabled({ ...base, cardEditing: false })).toBe(false);
    expect(optionalToggleEnabled({ ...base, canWrite: false })).toBe(false);
    expect(optionalToggleEnabled({ ...base, planStatus: 'active' })).toBe(false);
    expect(optionalToggleEnabled({ ...base, saving: true })).toBe(false);
  });

  it('the card draws the toggle in both modes and no ✕ for an Optional line', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'assignedPlan', 'AssignedPlanConfiguration.tsx'), 'utf-8');
    expect(src).toContain('renderIncluded=');
    expect(src).toContain('<YesNoToggle');
    expect(src).toContain('<YesNoToggleValue');
    expect(src).toContain('snapshot.optional_offers');
    expect(src).not.toContain('withoutEntry(');
  });

  // #4612: Mandatory lines first, then Optional ones, each A→Z; one order in both modes.
  describe('section row order (#4612)', () => {
    const r = (name: string, mandatory: boolean | undefined, member?: string) =>
      ({ product_name: name, mandatory, member }) as unknown as ProductBenefitRow & { member?: string };
    const names = (rows: Array<ProductBenefitRow & { member?: string }>) =>
      rows.map((x) => `${x.product_name}${x.member ? `/${x.member}` : ''}`);

    it('puts Mandatory first, then Optional, each alphabetical by Product name', () => {
      const rows = [r('Towel', false), r('zumba pass', true), r('Locker', false), r('Access', true), r('bottle', false)];
      expect(names(sortPlanSectionRows(rows, (x) => x))).toEqual(['Access', 'zumba pass', 'bottle', 'Locker', 'Towel']);
    });

    it('reads a line without the flag as Mandatory, as the grid tags it', () => {
      expect(names(sortPlanSectionRows([r('B', false), r('A', undefined)], (x) => x))).toEqual(['A', 'B']);
    });

    it('keeps the per-member rows of one Product together, in their order', () => {
      const rows = [r('Locker', false, 'Ana'), r('Bag', false), r('Locker', false, 'Ben')];
      expect(names(sortPlanSectionRows(rows, (x) => x))).toEqual(['Bag', 'Locker/Ana', 'Locker/Ben']);
    });

    it('turning an Optional line off or on does not move it', () => {
      // Held (included) and offered (not included) Optional lines sort together, by name only.
      const included = [r('Access', true), r('Locker', false), r('Towel', false)];
      const lockerOff = [r('Access', true), r('Towel', false), r('Locker', false)];
      expect(names(sortPlanSectionRows(lockerOff, (x) => x))).toEqual(names(sortPlanSectionRows(included, (x) => x)));
    });
  });

  it('the card sorts its rows and draws the read-only toggle disabled', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'assignedPlan', 'AssignedPlanConfiguration.tsx'), 'utf-8');
    expect(src).toContain('sortPlanSectionRows(');
    expect(src).toMatch(/<YesNoToggleValue[^>]*\bdisabled\b/);
  });
});
