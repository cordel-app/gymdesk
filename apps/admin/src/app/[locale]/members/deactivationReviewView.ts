// #4283 — the Deactivate member review: which of the Member's services are still
// active, read from the three reads the Products and Professional Services tabs
// already use. Pure: no React, no `t()`, no date arithmetic — every "still in
// the future" answer is the API's own (`GET /members/:id/products` lists only
// the recurring lines whose end date has not passed, the configuration read
// reports `is_current` / `is_past`, the wallet reports what is left). Nothing
// here deactivates anything or writes any row.

import type { MemberPlanRow } from './membershipConfiguration';
import type { PurchasedProduct } from './purchasedProductsView';

export type DeactivationItemKind = 'recurring_product' | 'plan' | 'professional_service';

export interface DeactivationReviewItem {
  kind: DeactivationItemKind;
  key: string;
  name: string;
  thumbnailUrl: string | null;
  /** Units of a recurring Product, 1 for a plan, sessions left for a Professional Service. */
  quantity: number;
  /** The end date (`YYYY-MM-DD`) of a recurring Product or a plan; `null` = open-ended or not applicable. */
  endsAt: string | null;
}

export interface DeactivationReviewGroup {
  kind: DeactivationItemKind;
  items: DeactivationReviewItem[];
}

/** One row of `GET /members/:id/professional-services/wallet`. */
export interface DeactivationWalletRow {
  professional_service_id: number;
  name: string;
  image_thumbnail_url?: string | null;
  image_url?: string | null;
  total_items: number;
}

/** A plan with an end date in the future also needs `plan_image_thumbnail_url` (#4283). */
export type DeactivationPlanRow = Pick<MemberPlanRow, 'id' | 'plan_name' | 'status' | 'ends_at' | 'is_current' | 'is_past'> & {
  plan_image_thumbnail_url?: string | null;
};

/** Not held yet: a line or plan still in the cart or awaiting its first payment. */
const NOT_HELD = new Set(['in_cart', 'pending_payment']);

/** Recurring Products the Member holds whose end date has not passed (the API lists no other recurring line). */
export function activeRecurringProducts(items: PurchasedProduct[]): DeactivationReviewItem[] {
  return items
    .filter((i) => i.source === 'recurring' && !NOT_HELD.has(i.status))
    .map((i) => ({
      kind: 'recurring_product' as const,
      key: `recurring-${i.id}`,
      name: i.product_name,
      thumbnailUrl: i.product_image_thumbnail_url ?? i.product_image_url ?? null,
      quantity: i.quantity ?? 1,
      endsAt: i.ends_at ?? null,
    }));
}

/** Plans still current (live, or cancelled with an end date not yet passed), never in the cart or awaiting payment. */
export function activePlans(plans: DeactivationPlanRow[]): DeactivationReviewItem[] {
  return plans
    .filter((p) => p.is_current === true && p.is_past !== true && !NOT_HELD.has(p.status))
    .map((p) => ({
      kind: 'plan' as const,
      key: `plan-${p.id}`,
      name: p.plan_name ?? '',
      thumbnailUrl: p.plan_image_thumbnail_url ?? null,
      quantity: 1,
      endsAt: p.ends_at ?? null,
    }));
}

/** Professional Services with sessions not yet consumed (the wallet's remaining total, booked ones included). */
export function unconsumedProfessionalServices(rows: DeactivationWalletRow[]): DeactivationReviewItem[] {
  return rows
    .filter((r) => Number(r.total_items) > 0)
    .map((r) => ({
      kind: 'professional_service' as const,
      key: `service-${r.professional_service_id}`,
      name: r.name,
      thumbnailUrl: r.image_thumbnail_url ?? r.image_url ?? null,
      quantity: Number(r.total_items),
      endsAt: null,
    }));
}

/** The modal's groups in display order; a group with nothing in it is left out. */
export function deactivationReviewGroups(input: {
  products: PurchasedProduct[];
  plans: DeactivationPlanRow[];
  wallet: DeactivationWalletRow[];
}): DeactivationReviewGroup[] {
  const groups: DeactivationReviewGroup[] = [
    { kind: 'recurring_product', items: activeRecurringProducts(input.products) },
    { kind: 'plan', items: activePlans(input.plans) },
    { kind: 'professional_service', items: unconsumedProfessionalServices(input.wallet) },
  ];
  return groups.filter((g) => g.items.length > 0);
}
