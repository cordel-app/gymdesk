/**
 * #3613 — Payments & Billing → Purchases' filters. They are the Billing Events page's filters
 * (#2886): the same state object and the same URL mapping (`billingEventFilters.ts`), sent to
 * `GET /payments/purchases`, which does all the narrowing (`api/src/domain/purchaseListFilters.ts`).
 * Two things differ and are this module's: the ID is a purchase's (`purchase_id`) and the Status
 * values are a purchase's. It filters nothing.
 */
import {
  amountParam, billingEventIdFilter, type BillingEventFilters,
} from '../billing-events/billingEventFilters';

/** A purchase's stored statuses, as the API's `PURCHASE_LIST_STATUSES` (one mirror). */
export const PURCHASE_STATUS_VALUES = ['in_cart', 'pending_payment', 'completed', 'cancelled'] as const;

/** The purchase statuses a filter state carries (a value from a Billing Events link is dropped). */
export function purchaseStatuses(status: readonly string[]): string[] {
  return status.filter((s) => (PURCHASE_STATUS_VALUES as readonly string[]).includes(s));
}

/** Appends the filters to `GET /payments/purchases`' query string. */
export function appendPurchaseApiFilters(p: URLSearchParams, f: BillingEventFilters): void {
  const id = billingEventIdFilter(f.id);
  if (id.kind === 'valid') p.set('purchase_id', String(id.id));
  if (f.memberId) p.set('member_id', String(f.memberId));
  if (f.product.trim()) p.set('product', f.product.trim());
  if (f.processedBy) p.set('processed_by', f.processedBy);
  if (f.paymentMethod) p.set('payment_method', f.paymentMethod);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  const min = amountParam(f.amountMin);
  const max = amountParam(f.amountMax);
  if (min !== null) p.set('amount_min', min);
  if (max !== null) p.set('amount_max', max);
  const statuses = purchaseStatuses(f.status);
  if (statuses.length > 0) p.set('status', statuses.join(','));
}
