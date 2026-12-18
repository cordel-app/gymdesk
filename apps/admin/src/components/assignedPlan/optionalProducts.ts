// #4158 — the Optional Products of an Assigned Plan as toggles.
//
// Staff used to drop an Optional line with a ✕ and could never add it back. Now every Optional
// Product the Plan configures stays on the card: the lines the assignment holds read as included,
// the Plan's other Optional lines (`snapshot.optional_offers`, the server's list, only while the plan
// is a Draft) read as not included at a Final Price of €0.00, and a toggle moves a Product between
// the two by sending the section's replace-all `PUT` with the Product added or removed. The prices
// are the server's, re-read after the write. Pure: no React, no `t()`, no request.

import type { ProductBenefitRow } from '@/lib/benefitEditing';
import type { AssignedPlanSnapshotBenefit } from './types';

/** One Optional line of the Plan the assignment does not hold, as the server reports it. */
export interface OptionalPlanOffer {
  product_id: number;
  quantity: number;
  product_name: string;
  product_type: string;
  product_billing_frequency: string | null;
  product_status?: string;
  product_sharing_type?: string | null;
  product_image_url?: string | null;
  product_image_thumbnail_url?: string | null;
  action: ProductBenefitRow['action'];
  value: number | null;
  frequency?: ProductBenefitRow['frequency'];
  /** #4338 — the Plan line's Direct Adjustment pair, carried onto the line the toggle adds. */
  direct_adjustment_action?: string | null;
  direct_adjustment_value?: number | null;
  original_price_incl_tax: number | null;
  original_line_price_incl_tax: number | null;
}

/** The row the grid draws for an offer: not included, so its Final Price is €0.00. */
export function offerViewRow(offer: OptionalPlanOffer): ProductBenefitRow {
  return {
    product_id: offer.product_id,
    quantity: offer.quantity,
    product_name: offer.product_name,
    product_type: offer.product_type,
    product_billing_frequency: offer.product_billing_frequency,
    product_status: 'active',
    action: offer.action,
    value: offer.value,
    ...(offer.frequency !== undefined && { frequency: offer.frequency }),
    mandatory: false,
    direct_adjustment_action: offer.direct_adjustment_action ?? null,
    direct_adjustment_value: offer.direct_adjustment_value ?? null,
    original_price_incl_tax: offer.original_price_incl_tax,
    original_line_price_incl_tax: offer.original_line_price_incl_tax,
    final_price_incl_tax: 0,
    final_line_price_incl_tax: 0,
    direct_discount_line_incl_tax: null,
    applied_promotions: [],
    applied_promotion_benefits: [],
  } as ProductBenefitRow;
}

/** An offer in the shape of a snapshot line, for the row's thumbnail and its detail modal. */
export function offerAsLine(offer: OptionalPlanOffer): AssignedPlanSnapshotBenefit {
  return {
    id: -offer.product_id,
    product_id: offer.product_id,
    quantity: offer.quantity,
    item_name: offer.product_name,
    item_type: offer.product_type,
    item_billing_frequency: offer.product_billing_frequency,
    unit_price: 0,
    currency: null,
    action: offer.action as AssignedPlanSnapshotBenefit['action'],
    value: offer.value,
    frequency: (offer.frequency ?? null) as AssignedPlanSnapshotBenefit['frequency'],
    mandatory: false,
    original_price_incl_tax: offer.original_price_incl_tax,
    final_price_incl_tax: 0,
    original_line_price_incl_tax: offer.original_line_price_incl_tax,
    final_line_price_incl_tax: 0,
    image_url: offer.product_image_url ?? null,
    image_thumbnail_url: offer.product_image_thumbnail_url ?? null,
  } as AssignedPlanSnapshotBenefit;
}

/**
 * The section's `PUT` rows with the offer turned on: the Plan's own line (quantity, treatment,
 * renewal Frequency, Direct Discount), Optional. No member is named — the server allocates it.
 */
export function withOptionalProduct(drafts: ProductBenefitRow[], offer: OptionalPlanOffer): ProductBenefitRow[] {
  if (drafts.some((d) => d.product_id === offer.product_id)) return drafts;
  return [...drafts, {
    product_id: offer.product_id,
    quantity: offer.quantity,
    product_name: offer.product_name,
    product_type: offer.product_type,
    product_billing_frequency: offer.product_billing_frequency,
    product_status: 'active',
    action: offer.action,
    value: offer.value,
    ...(offer.frequency !== undefined && { frequency: offer.frequency }),
    mandatory: false,
    direct_adjustment_action: offer.direct_adjustment_action ?? null,
    direct_adjustment_value: offer.direct_adjustment_value ?? null,
  } as ProductBenefitRow];
}

/** The section's `PUT` rows with an Optional Product turned off: every line of it leaves. */
export function withoutOptionalProduct(drafts: ProductBenefitRow[], productId: number): ProductBenefitRow[] {
  return drafts.filter((d) => d.product_id !== productId || d.mandatory !== false);
}

/**
 * #4606 — a held Optional line the draft turned off, as the offer the grid keeps drawing for it
 * (off, €0.00) so it can be turned back on before Save. Built from the stored line itself, since
 * the server lists as offers only the Optional Products the assignment does not hold.
 */
export function offerFromLine(line: AssignedPlanSnapshotBenefit, draft: ProductBenefitRow): OptionalPlanOffer {
  return {
    product_id: line.product_id,
    quantity: line.quantity,
    product_name: line.item_name,
    product_type: line.item_type,
    product_billing_frequency: line.item_billing_frequency,
    product_image_url: line.image_url ?? null,
    product_image_thumbnail_url: line.image_thumbnail_url ?? null,
    action: line.action as ProductBenefitRow['action'],
    value: line.value ?? null,
    ...(line.frequency != null && { frequency: line.frequency as ProductBenefitRow['frequency'] }),
    direct_adjustment_action: (draft.direct_adjustment_action as string | null | undefined) ?? null,
    direct_adjustment_value: draft.direct_adjustment_value != null ? Number(draft.direct_adjustment_value) : null,
    original_price_incl_tax: line.original_price_incl_tax ?? null,
    original_line_price_incl_tax: line.original_line_price_incl_tax ?? null,
  };
}

/**
 * Whether the toggle can be changed: the card is in Edit mode on a Draft the caller may write and
 * nothing is being saved. #4606: the toggle edits the card's draft, so Cancel discards it and Save
 * sends it with every other section. Otherwise the toggle is drawn as a value.
 */
export function optionalToggleEnabled(opts: {
  cardEditing: boolean; canWrite: boolean; planStatus: string; saving: boolean;
}): boolean {
  return opts.cardEditing && opts.canWrite && opts.planStatus === 'in_cart' && !opts.saving;
}

/**
 * #4612 — the order a section's rows are drawn in: Mandatory lines first, then Optional ones (held
 * or offered alike), each group A→Z by Product name. One order for both modes, so Edit, Cancel and
 * the Included toggle never move a row. Stable, so the per-member rows of one Product stay together
 * in the order they arrived.
 */
export function sortPlanSectionRows<T>(items: readonly T[], rowOf: (item: T) => Pick<ProductBenefitRow, 'mandatory' | 'product_name'>): T[] {
  return items
    .map((item, i) => ({ item, i, row: rowOf(item) }))
    .sort((a, b) => {
      const ma = a.row.mandatory !== false ? 0 : 1;
      const mb = b.row.mandatory !== false ? 0 : 1;
      if (ma !== mb) return ma - mb;
      const byName = (a.row.product_name ?? '').localeCompare(b.row.product_name ?? '', undefined, { sensitivity: 'base' });
      return byName !== 0 ? byName : a.i - b.i;
    })
    .map((x) => x.item);
}
