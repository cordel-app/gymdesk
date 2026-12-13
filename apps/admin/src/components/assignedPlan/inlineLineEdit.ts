// #2835 stage 1 — the Assigned Plan breakdown edited in place.
//
// Pressing a section's Edit no longer swaps its grid for a different form: the
// same rows stay in the same columns, the Direct Adjustment and Adjustment Value
// cells become controls (#4338 stage 2) and an Optional line gains a ✕. What a section's draft *is* lives here
// so the grid and the payload cannot disagree: each entry pairs the row the
// grid draws with the row the section's replace-all `PUT` sends.
//
// Pure: no React, no `t()`, no request. Nothing is priced here — the Final
// Price and the totals are the server's, re-read after Save (CLAUDE.md: no
// business logic in the frontend).

import type { ProductBenefitRow } from '@/lib/benefitEditing';
import {
  NO_ADJUSTMENT, adjustmentDraftFrom, isValidAdjustmentDraft, type AdjustmentDraft,
} from '@/lib/directAdjustment';

export interface LineEntry<L = unknown> {
  /** The snapshot line the row belongs to (its thumbnail, its detail modal). */
  line: L;
  /** What the grid draws: the read-only row, with the draft's discount on it. */
  view: ProductBenefitRow;
  /** What the section's `PUT` sends for this row. */
  draft: ProductBenefitRow;
}

/**
 * Pairs each drawn row with its draft row. The two lists are produced from the
 * same lines by the same allocation (one row per member of an Individual
 * Product, one for a Shared one), so they line up one to one; a caller whose
 * lists do not is refused rather than silently mispaired.
 */
export function pairLineEntries<L>(
  views: { line: L; row: ProductBenefitRow }[],
  drafts: ProductBenefitRow[],
): LineEntry<L>[] {
  if (views.length !== drafts.length) {
    throw new Error(`pairLineEntries: ${views.length} rows drawn for ${drafts.length} draft rows`);
  }
  return views.map((v, i) => ({
    line: v.line,
    view: {
      ...v.row,
      ...(drafts[i].direct_adjustment_action !== undefined && {
        direct_adjustment_action: drafts[i].direct_adjustment_action,
        direct_adjustment_value: drafts[i].direct_adjustment_value ?? null,
      }),
    },
    draft: drafts[i],
  }));
}

/** Only an Optional line (its own Mandatory flag off, #1184) may be removed. */
export function canRemoveLine(row: Pick<ProductBenefitRow, 'mandatory'>): boolean {
  return row.mandatory === false;
}

/** A row's Direct Adjustment as a draft (#4338 stage 2), a legacy percentage included. */
export function rowAdjustment(row: ProductBenefitRow): AdjustmentDraft {
  return adjustmentDraftFrom(row.direct_adjustment_action, row.direct_adjustment_value, row.direct_discount_percent);
}

/**
 * #4338 stage 2 — the entry at `index` with its Direct Adjustment set, on both halves. The draft row
 * then carries the pair (and no legacy percentage), which is what its section's `PUT` sends.
 */
export function withEntryAdjustment<L>(entries: LineEntry<L>[], index: number, adj: AdjustmentDraft): LineEntry<L>[] {
  const fields = {
    direct_adjustment_action: adj.action === '' ? NO_ADJUSTMENT : adj.action,
    direct_adjustment_value: adj.value === '' ? null : adj.value,
  };
  return entries.map((e, i) => {
    if (i !== index) return e;
    const { direct_discount_percent: _drop, ...draft } = e.draft;
    return { ...e, view: { ...e.view, ...fields }, draft: { ...draft, ...fields } };
  });
}

/** The entries without the one at `index` — refused for a Mandatory line. */
export function withoutEntry<L>(entries: LineEntry<L>[], index: number): LineEntry<L>[] {
  const entry = entries[index];
  if (!entry || !canRemoveLine(entry.draft)) return entries;
  return entries.filter((_, i) => i !== index);
}

/** Whether every edited line's adjustment may be sent (`isValidAdjustmentDraft()`). */
export function entriesAdjustmentsValid<L>(entries: LineEntry<L>[]): boolean {
  return entries.every((e) => e.draft.direct_adjustment_action === undefined || isValidAdjustmentDraft(rowAdjustment(e.draft)));
}
