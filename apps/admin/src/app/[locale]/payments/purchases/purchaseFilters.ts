/**
 * #3613 — Payments & Billing → Purchases' filters. They are the Billing Events page's filters
 * (#2886): the same state object and the same URL mapping (`billingEventFilters.ts`), sent to
 * `GET /payments/purchases`, which does all the narrowing (`api/src/domain/purchaseListFilters.ts`).
 * Two things differ and are this module's: the ID is a purchase's (`purchase_id`) and the Status
 * values are a purchase's. It filters nothing.
 */
import {
  amountParam, billingEventIdFilter, filtersFromUrl, filtersToUrl, type BillingEventFilters,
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

// ── #4648: the Purchases page's default date filter ──────────────────────────
//
// The page opens on the purchases created in the last month instead of the
// whole history. The date filter is the purchase's creation day
// (`purchases.created_at`, the Created At column): the API's `from`/`to` on
// `GET /payments/purchases` are that field (`api/src/domain/purchaseListFilters.ts`),
// so the rows, the total and the pages all follow it. Only the Purchases page
// reads its URL through the two functions below; Billing Events keeps its own
// contract (#4646).
//
// The URL contract:
//   * no `from`/`to` and no other filter → the last month, ending today (a
//     plain open, the sidebar item), kept as a clean URL;
//   * no `from`/`to` but another filter (`?id=`, `?memberId=`, `?status=`, …)
//     → every date, so a link to one purchase or one Member never hides an
//     older purchase behind the default;
//   * `period=all` → every date (what *Show every date* / *Clear filters*
//     write when nothing else narrows the list);
//   * `from`/`to` → exactly those.

/** The `period` value that says "every date" explicitly. */
export const ALL_DATES_PARAM = 'all';

export interface PurchaseDateRange { from: string; to: string }

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today as `YYYY-MM-DD`, on the calendar of the person looking at the page. */
export function todayIsoDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The last month, ending `today` (both days inclusive): from the same day one
 * calendar month earlier, clamped to that month's last day (31 March → 28/29
 * February), to today.
 */
export function lastMonthRange(today: string): PurchaseDateRange {
  const m = ISO_DAY.exec(today);
  if (!m) return { from: '', to: '' };
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  const day = Number(m[3]);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const lastDayOfPrev = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return { from: `${prevYear}-${pad(prevMonth)}-${pad(Math.min(day, lastDayOfPrev))}`, to: today };
}

/** Whether a filter state's dates are exactly the default range for `today`. */
export function isDefaultPurchaseDateRange(f: Pick<BillingEventFilters, 'from' | 'to'>, today: string): boolean {
  const d = lastMonthRange(today);
  return f.from === d.from && f.to === d.to;
}

/** The Purchases page's filters as its URL describes them, default date range included. */
export function purchaseFiltersFromUrl(params: { get(name: string): string | null }, today: string): BillingEventFilters {
  const raw = filtersFromUrl(params);
  const f: BillingEventFilters = { ...raw, userMembershipId: null, planName: '', status: purchaseStatuses(raw.status) };
  if (params.get('period') === ALL_DATES_PARAM) return { ...f, from: '', to: '' };
  if (f.from || f.to) return f;
  const narrowedElsewhere = filtersToUrl(f).toString() !== '';
  return narrowedElsewhere ? f : { ...f, ...lastMonthRange(today) };
}

/** The Purchases page URL's query string; reading it back (the same day) gives the same filters. */
export function purchaseFiltersToUrl(f: BillingEventFilters, today: string): URLSearchParams {
  const p = filtersToUrl({ ...f, from: '', to: '' });
  const narrowedElsewhere = p.toString() !== '';
  if (!f.from && !f.to) {
    if (!narrowedElsewhere) p.set('period', ALL_DATES_PARAM);
  } else if (narrowedElsewhere || !isDefaultPurchaseDateRange(f, today)) {
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
  }
  return p;
}
