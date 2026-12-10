/**
 * #4260 — Payments & Billing → Purchases' sort: the shared header sort (#3697, `lib/listSort.ts`)
 * over the keys `GET /payments/purchases` declares (`api/src/domain/purchaseListSort.ts`, one
 * mirror). The API orders every page; this module only names the keys, the starting order and
 * how the sort rides in the page's URL. It compares no rows.
 */
import { appendListSortParams, type ListSort } from '@/lib/listSort';

export const PURCHASE_SORT_KEYS = [
  'id', 'purchase', 'owner', 'created_by', 'created_at', 'modified_at', 'total_amount', 'status',
] as const;
export type PurchaseSortKey = (typeof PURCHASE_SORT_KEYS)[number];
export type PurchaseSort = ListSort<PurchaseSortKey>;

/** The list's order before #4260, kept as its starting sort: newest first. */
export const DEFAULT_PURCHASE_SORT: PurchaseSort = { key: 'created_at', direction: 'desc' };

export function isPurchaseSortKey(v: unknown): v is PurchaseSortKey {
  return typeof v === 'string' && (PURCHASE_SORT_KEYS as readonly string[]).includes(v);
}

/** The sort a URL carries; an unknown key or direction falls back to the starting sort. */
export function purchaseSortFromUrl(p: { get(name: string): string | null }): PurchaseSort {
  const key = p.get('sort');
  const order = p.get('order');
  if (!isPurchaseSortKey(key)) return DEFAULT_PURCHASE_SORT;
  return { key, direction: order === 'asc' || order === 'desc' ? order : 'asc' };
}

/** Writes the sort into a query string, the starting sort writing nothing (a clean URL). */
export function appendPurchaseSortToUrl(p: URLSearchParams, sort: PurchaseSort): void {
  if (sort.key === DEFAULT_PURCHASE_SORT.key && sort.direction === DEFAULT_PURCHASE_SORT.direction) return;
  appendListSortParams(p, sort);
}

/** Writes the sort into `GET /payments/purchases`' query string. */
export function appendPurchaseApiSort(p: URLSearchParams, sort: PurchaseSort): void {
  appendListSortParams(p, sort);
}
