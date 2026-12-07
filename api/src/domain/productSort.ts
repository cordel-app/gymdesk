import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 6: the sortable columns of the two Products lists (a gym's own
 * Products and Cordel's Base Products), keyed by the column the header sorts,
 * read through `parseListSort()`.
 *
 * Each expression orders by the value the row shows, in its own type:
 *
 * - Name is the base `name` the row prints.
 * - Price is the VAT-inclusive figure the row shows (`computePriceFields()`:
 *   the amount grossed up when its rate is exclusive, the stored amount
 *   otherwise), as a number — never the formatted text. A Base Product has no
 *   tax rate, so its Price is its stored amount.
 * - Tax Rate is the rate percentage (gym list only: a template has none).
 * - Frequency orders by the length of the period it bills, never by the
 *   stored word (`four_weeks` would sort before `month` and after `year`):
 *   Once (and a legacy Per Session, which names no period) first, then Week,
 *   4 Weeks, Month, Year.
 * - Units is the integer, Created At the DATETIME.
 *
 * The gym list opens in the custom order staff set by dragging (#3990,
 * `products.position`) under the `position` key, which no header offers, so the
 * page shows no active column until one is clicked (an unknown key, such as the
 * `default` the page sent before #3990, falls back to it). Each expression is a column of `gc`/`tr`/`bp`,
 * never request input.
 */
const frequencyRank = (alias: string) => `CASE ${alias}.billing_frequency
  WHEN 'once' THEN 0 WHEN 'per_session' THEN 0 WHEN 'week' THEN 7 WHEN 'four_weeks' THEN 28
  WHEN 'month' THEN 30 WHEN 'year' THEN 365 ELSE NULL END`;

const shared = (alias: string) => ({
  name: `${alias}.name`,
  type: `${alias}.type`,
  units: `${alias}.units`,
  frequency: frequencyRank(alias),
  created_by: `${alias}.created_by`,
  created_at: `${alias}.created_at`,
  status: `${alias}.status`,
  enrollment_status: `${alias}.enrollment_status`,
});

export type BaseProductSortKey = keyof ReturnType<typeof shared> | 'price';
export type ProductSortKey = BaseProductSortKey | 'tax_rate' | 'position';

export const PRODUCT_SORT: ListSortSpec<ProductSortKey> = {
  columns: {
    ...shared('gc'),
    price: `CASE WHEN gc.amount IS NULL THEN NULL
      WHEN tr.rate_percent IS NOT NULL AND gc.tax_behavior = 'exclusive' THEN gc.amount * (1 + tr.rate_percent / 100)
      ELSE gc.amount END`,
    tax_rate: 'tr.rate_percent',
    // #3990: the order staff set by dragging; the list's default.
    position: 'gc.position',
  },
  defaultKey: 'position',
  tiebreaker: 'gc.id',
};

export const BASE_PRODUCT_SORT: ListSortSpec<BaseProductSortKey> = {
  columns: { ...shared('bp'), price: 'bp.amount' },
  defaultKey: 'name',
  tiebreaker: 'bp.id',
};
