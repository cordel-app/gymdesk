/**
 * #3613 — the filters of the gym-wide Purchases list (`GET /payments/purchases` with no
 * `member_id`), spelled once as SQL over `purchases p`. They are the Billing Events list's
 * filters (#2886) read for a purchase, and every one of them that is about money or a payment is
 * asked of the purchase's own Billing Events (`billing_events.purchase_id`, #3251) through
 * `billingEventListFilterSql()` — the Billing Events list's own SQL, never a second spelling.
 *
 * - `product`: the purchase holds an item with that name — a Billing Event of it matching the
 *   Billing Events `product` filter, a standalone Product snapshot it wrote, a line of a plan
 *   snapshot it wrote, or that plan's Membership Plan name. Partial, case-insensitive.
 * - `processed_by`: the purchase's own `created_by`, or a Billing Event of it matching the
 *   Billing Events `processed_by` filter (the event's or an attempt's actor).
 * - `payment_method`: a Billing Event of the purchase whose latest attempt carries that method.
 * - `date_from` / `date_to`: the purchase's creation day (the Created At column), inclusive.
 * - `amount_min` / `amount_max`: the purchase's Total Amount (`purchaseTotalAmount()`, below in
 *   SQL), inclusive; a purchase with no priced Billing Event has none and is excluded by either.
 * - `status`: the purchase's stored status (`purchases.status`), any of the given values.
 *
 * Every filter narrows and they combine with AND; an absent one does nothing.
 */
import { billingEventListFilterSql, likeContains } from './billingEventListFilters';
import { planNameSql } from './planDisplayName';

export const PURCHASE_LIST_STATUSES = ['in_cart', 'pending_payment', 'completed', 'cancelled'] as const;
export type PurchaseListStatus = (typeof PURCHASE_LIST_STATUSES)[number];

export interface PurchaseListFilter {
  product?: string;
  processed_by?: string;
  payment_method?: string;
  date_from?: string;
  date_to?: string;
  amount_min?: number;
  amount_max?: number;
  status?: readonly string[];
}

/**
 * `purchaseTotalAmount()` in SQL: the sum of the purchase's priced, non-cancelled Billing Events,
 * else the latest priced event's amount, else NULL. `domain/purchaseTotal.ts` is the rule.
 */
export const PURCHASE_TOTAL_SQL = `COALESCE(
  (SELECT SUM(bt.amount) FROM billing_events bt
    WHERE bt.purchase_id = p.id AND bt.gym_id = p.gym_id AND bt.amount IS NOT NULL AND bt.cancelled_at IS NULL),
  (SELECT bt.amount FROM billing_events bt
    WHERE bt.purchase_id = p.id AND bt.gym_id = p.gym_id AND bt.amount IS NOT NULL
    ORDER BY bt.id DESC LIMIT 1))`;

/** A Billing Event of the purchase satisfying the Billing Events list's filter `f`. */
function eventOfPurchaseSql(f: Parameters<typeof billingEventListFilterSql>[0]): { clause: string; params: unknown[] } | null {
  const inner = billingEventListFilterSql(f);
  if (inner.clauses.length === 0) return null;
  return {
    clause: `EXISTS (SELECT 1 FROM billing_events be
                      WHERE be.purchase_id = p.id AND be.gym_id = p.gym_id AND ${inner.clauses.join(' AND ')})`,
    params: inner.params,
  };
}

export function purchaseListFilterSql(f: PurchaseListFilter): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  const product = f.product?.trim();
  if (product) {
    const like = likeContains(product);
    const ev = eventOfPurchaseSql({ product }) as { clause: string; params: unknown[] };
    clauses.push(`(${ev.clause}
      OR EXISTS (SELECT 1 FROM product_periodical_snapshots s WHERE s.purchase_id = p.id AND s.gym_id = p.gym_id AND s.product_name LIKE ?)
      OR EXISTS (SELECT 1 FROM product_oneoff_snapshots s WHERE s.purchase_id = p.id AND s.gym_id = p.gym_id AND s.product_name LIKE ?)
      OR EXISTS (SELECT 1 FROM product_session_snapshots s WHERE s.purchase_id = p.id AND s.gym_id = p.gym_id AND s.product_name LIKE ?)
      OR EXISTS (SELECT 1 FROM plan_snapshots ps
                   LEFT JOIN membership_plans mp ON mp.id = ps.membership_plan_id AND mp.gym_id = ps.gym_id
                  WHERE ps.purchase_id = p.id AND ps.gym_id = p.gym_id AND (
                    ${planNameSql('mp')} LIKE ?
                    OR EXISTS (SELECT 1 FROM membership_plan_translations mpt WHERE mpt.membership_plan_id = mp.id AND mpt.name LIKE ?)
                    OR EXISTS (SELECT 1 FROM plan_session_snapshots l WHERE l.plan_snapshot_id = ps.id AND l.item_name LIKE ?)
                    OR EXISTS (SELECT 1 FROM plan_oneoff_snapshots l WHERE l.plan_snapshot_id = ps.id AND l.item_name LIKE ?)
                    OR EXISTS (SELECT 1 FROM plan_periodical_snapshots l WHERE l.plan_snapshot_id = ps.id AND l.item_name LIKE ?))))`);
    params.push(...ev.params, like, like, like, like, like, like, like, like);
  }

  const processedBy = f.processed_by?.trim();
  if (processedBy) {
    const ev = eventOfPurchaseSql({ processed_by: processedBy }) as { clause: string; params: unknown[] };
    clauses.push(`(p.created_by = ? OR ${ev.clause})`);
    params.push(processedBy, ...ev.params);
  }

  const method = f.payment_method?.trim();
  if (method) {
    const ev = eventOfPurchaseSql({ payment_method: method }) as { clause: string; params: unknown[] };
    clauses.push(ev.clause);
    params.push(...ev.params);
  }

  if (f.date_from) { clauses.push('DATE(p.created_at) >= ?'); params.push(f.date_from); }
  if (f.date_to) { clauses.push('DATE(p.created_at) <= ?'); params.push(f.date_to); }
  if (f.amount_min !== undefined) { clauses.push(`${PURCHASE_TOTAL_SQL} >= ?`); params.push(f.amount_min); }
  if (f.amount_max !== undefined) { clauses.push(`${PURCHASE_TOTAL_SQL} <= ?`); params.push(f.amount_max); }

  const statuses = (f.status ?? []).filter((s) => (PURCHASE_LIST_STATUSES as readonly string[]).includes(s));
  if (statuses.length > 0) {
    clauses.push(`p.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }

  return { clauses, params };
}
