import { appendListSortParams, type ListSort } from '@/lib/listSort';

/**
 * #3697 stage 6: the columns the two Products lists (a gym's own Products and
 * Cordel's Base Products) sort by, mirroring the API's `domain/productSort.ts`.
 * Pure, so a test keeps the two in step.
 *
 * Tax Rate sorts on the gym list only — a Base Product carries no tax rate, so
 * every template reads `—`. The gym list opens in its own order (System
 * Products first, then by name) under the `default` key, which no header
 * offers, so no column reads as active until one is clicked.
 */
export type ProductSortKey =
  | 'name' | 'type' | 'units' | 'price' | 'tax_rate' | 'frequency'
  | 'created_by' | 'created_at' | 'status' | 'enrollment_status' | 'default';

export type ProductList = 'gym' | 'base';

export const DEFAULT_PRODUCT_SORT: Record<ProductList, ListSort<ProductSortKey>> = {
  gym: { key: 'default', direction: 'asc' },
  base: { key: 'name', direction: 'asc' },
};

const BASE_COLUMNS: Readonly<Record<string, ProductSortKey>> = {
  name: 'name', type: 'type', units: 'units', price: 'price', frequency: 'frequency',
  created_by: 'created_by', created_at: 'created_at', status: 'status', enrollment_status: 'enrollment_status',
};

const COLUMN_SORT_KEYS: Record<ProductList, Readonly<Record<string, ProductSortKey>>> = {
  gym: { ...BASE_COLUMNS, tax_rate: 'tax_rate' },
  base: BASE_COLUMNS,
};

/** Which sort key a list column offers in a given list, or null. */
export function productColumnSortKey(columnKey: string, list: ProductList): ProductSortKey | null {
  return COLUMN_SORT_KEYS[list][columnKey] ?? null;
}

/** The list request's query: the toolbar's filters plus the clicked header. */
export function productListQuery(filters: Record<string, string>, sort: ListSort<ProductSortKey>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v.trim()) params.set(k, v.trim());
  appendListSortParams(params, sort);
  return `?${params.toString()}`;
}
