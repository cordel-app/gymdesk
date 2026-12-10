import type { ListSortSpec } from './listSort';
import { PURCHASE_TOTAL_SQL } from './purchaseListFilters';

/**
 * #4260: the sortable columns of the Purchases list (`GET /payments/purchases`), read through
 * `parseListSort()` (#3697). Each key orders by the value its column shows, by its real type:
 * the id and Total Amount as numbers (`PURCHASE_TOTAL_SQL`, the Total Amount filter's own
 * expression), the three timestamps as dates and the texts as the database's collation. A NULL
 * (no total, never modified, no actor) sorts first ascending and last descending, and `p.id`
 * breaks every tie, so a page boundary never moves. With no `sort` the list keeps its order
 * before #4260: newest first.
 */
export type PurchaseSortKey =
  | 'id' | 'purchase' | 'owner' | 'created_by' | 'created_at' | 'modified_at' | 'total_amount' | 'status';

export const PURCHASE_SORT: ListSortSpec<PurchaseSortKey> = {
  columns: {
    id: 'p.id',
    purchase: 'p.name',
    owner: 'o.name',
    created_by: 'p.created_by',
    created_at: 'p.created_at',
    modified_at: 'p.modified_at',
    total_amount: PURCHASE_TOTAL_SQL,
    status: 'p.status',
  },
  defaultKey: 'created_at',
  defaultDirection: 'desc',
  tiebreaker: 'p.id',
};
