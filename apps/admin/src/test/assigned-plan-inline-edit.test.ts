// #2835 stage 1 — the Assigned Plan breakdown edited in place: which line may be
// removed and how a chosen Direct Adjustment (#4338 stage 2) lands on both halves
// of an entry.
import { describe, expect, it } from 'vitest';
import {
  canRemoveLine,
  entriesAdjustmentsValid,
  pairLineEntries,
  rowAdjustment,
  withEntryAdjustment,
  withoutEntry,
} from '@/components/assignedPlan/inlineLineEdit';
import { toBenefitItems, type ProductBenefitRow } from '@/lib/benefitEditing';

const row = (over: Partial<ProductBenefitRow> = {}): ProductBenefitRow => ({
  product_id: 1, quantity: 1, product_name: 'Towel', product_type: 'fee',
  product_billing_frequency: 'month', product_status: 'active', ...over,
});

function entries() {
  const optional = row({ product_id: 1, mandatory: false, direct_adjustment_action: 'no_adjustment', direct_adjustment_value: null });
  const mandatory = row({ product_id: 2, mandatory: true, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: '10' });
  return pairLineEntries(
    [{ line: 'a', row: { ...optional, final_price_incl_tax: 5 } }, { line: 'b', row: mandatory }],
    [optional, mandatory],
  );
}

describe('removing a line (§3)', () => {
  it('offers removal for an Optional line only', () => {
    expect(canRemoveLine({ mandatory: false })).toBe(true);
    expect(canRemoveLine({ mandatory: true })).toBe(false);
    // A line written before its own flag existed is Mandatory (#1184).
    expect(canRemoveLine({})).toBe(false);
  });

  it('drops an Optional entry and refuses a Mandatory one', () => {
    const e = entries();
    expect(withoutEntry(e, 0).map((x) => x.draft.product_id)).toEqual([2]);
    expect(withoutEntry(e, 1)).toBe(e);
  });
});

describe('Direct Adjustment inline (#4338 stage 2)', () => {
  it('keeps the drawn row beside its draft and carries the draft adjustment onto it', () => {
    const e = entries();
    expect(rowAdjustment(e[1].view)).toEqual({ action: 'percentage_discount', value: '10' });
    // The rest of the drawn row is untouched: prices stay the server's.
    expect(e[0].view.final_price_incl_tax).toBe(5);
  });

  it('sets the chosen adjustment on both halves of one entry only', () => {
    const e = withEntryAdjustment(entries(), 0, { action: 'fixed_price', value: '12.5' });
    expect(rowAdjustment(e[0].draft)).toEqual({ action: 'fixed_price', value: '12.5' });
    expect(rowAdjustment(e[0].view)).toEqual({ action: 'fixed_price', value: '12.5' });
    expect(rowAdjustment(e[1].draft)).toEqual({ action: 'percentage_discount', value: '10' });
  });

  it('sends the pair once an adjustment is chosen', () => {
    const legacy = pairLineEntries([{ line: 'a', row: row() }], [row()]);
    const e = withEntryAdjustment(legacy, 0, { action: 'waive', value: '' });
    expect(toBenefitItems([e[0].draft])[0]).toEqual({
      product_id: 1, quantity: 1, direct_adjustment_action: 'waive', direct_adjustment_value: null,
    });
    const none = withEntryAdjustment(legacy, 0, { action: '', value: '' });
    expect(toBenefitItems([none[0].draft])[0]).toMatchObject({ direct_adjustment_action: 'no_adjustment', direct_adjustment_value: null });
  });

  it('reads only the stored pair (#4338 stage 3: no legacy percentage)', () => {
    expect(rowAdjustment(row({ direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 20 })))
      .toEqual({ action: 'percentage_discount', value: '20' });
    expect(rowAdjustment(row({ direct_adjustment_action: null }))).toEqual({ action: '', value: '' });
  });

  it('refuses rows that do not pair one to one', () => {
    expect(() => pairLineEntries([{ line: 'a', row: row() }], [])).toThrow();
  });

  it('validates every edited line before a save', () => {
    expect(entriesAdjustmentsValid(entries())).toBe(true);
    expect(entriesAdjustmentsValid(withEntryAdjustment(entries(), 0, { action: 'percentage_discount', value: '150' }))).toBe(false);
    expect(entriesAdjustmentsValid(withEntryAdjustment(entries(), 0, { action: 'fixed_discount', value: '' }))).toBe(false);
  });
});
