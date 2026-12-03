import { SYSTEM_ACTOR } from '../domain/auditActor';
import { db } from '../infra/db';
import { JobReport } from '../infra/job-run-log';
import type { JobReportProcessStatus, JobRunOptions } from '../domain/jobDiagnostics';
import { abandonedRequestHours } from '../domain/paymentRequestExpiry';
import { billingAuditState, recordPaymentOutcomeAudit } from './billing-event-audit';
import { cancelAbandonedPurchases, selectAbandonedPurchases } from './me-products';
import { expireCartInTx, expireCarts, selectExpiredCarts } from './cart-expiry';
import { expireDueCheckouts, selectDueCheckoutEvents } from './checkout-expiry';
import { reconcileAbandonedRequests, selectAbandonedForReconcile } from './payment-settlement';
import { reconcilePendingProviderRefunds, selectPendingRefundOriginals } from './billing-event-refunds';
import type { logger } from '../lib/logger';

type Log = typeof logger;

/**
 * `POST /billing/cleanup` (#789, #2087, #1121, #3274, #3307, #2480) — the steps, in the order the
 * route has always run them. Extracted by #3808 stage 7 so the Debug / Sandbox run takes the very
 * same selections (each step's own selector, narrowed to the gym scope in its query).
 */

/** The rows of a pending request the cleanup expires, with what a report names. */
interface ExpirableRequestRow { id: number; gym_id: string; member_id: number | null; amount: string | number | null; billing_event_id: number | null }

/** Never opened: the link's own deadline passed with the token unused. */
function unopenedWhere(gymId: string | null): { where: string; params: unknown[] } {
  return {
    where: `status = 'pending'
         AND page_token IS NOT NULL
         AND page_token_expires < UTC_TIMESTAMP()${gymId ? ' AND gym_id = ?' : ''}`,
    params: gymId ? [gymId] : [],
  };
}

/**
 * Opened and abandoned: past the long window (added in SQL so the comparison stays in the
 * database's UTC clock, the one `page_token_expires` was written against), and either with no
 * provider payment to ask about or one the provider reported with no outcome (`writeOff`).
 */
function abandonedWhere(hours: number, writeOff: number[], gymId: string | null): { where: string; params: unknown[] } {
  const writeOffClause = writeOff.length > 0
    ? `(provider_ref IS NULL OR id IN (${writeOff.map(() => '?').join(',')}))`
    : 'provider_ref IS NULL';
  return {
    where: `status = 'pending'
         AND page_token IS NULL
         AND page_token_expires < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)
         AND ${writeOffClause}${gymId ? ' AND gym_id = ?' : ''}`,
    params: [hours, ...writeOff, ...(gymId ? [gymId] : [])],
  };
}

async function selectExpirableRequests(where: string, params: unknown[]): Promise<ExpirableRequestRow[]> {
  const { rows } = await db.query<ExpirableRequestRow>(
    `SELECT id, gym_id, member_id, amount, billing_event_id FROM payment_requests WHERE ${where} ORDER BY id`, params);
  return rows;
}

/**
 * #3571: expires the pending payment requests a `WHERE` names and audits each
 * one's outcome (`payment_outcome_changed`, system source `cleanup`) in the same
 * transaction. The rows are locked and re-checked (`status = 'pending'`), so a
 * webhook that settled one in between wins and the write-off records nothing
 * for it. Returns the rows it expired.
 */
async function expireRequestsAudited(where: string, params: unknown[]): Promise<ExpirableRequestRow[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<ExpirableRequestRow>(
      `SELECT id, gym_id, member_id, amount, billing_event_id FROM payment_requests WHERE ${where} FOR UPDATE`, params);
    const ids = rows.map((r) => Number(r.id));
    if (ids.length === 0) return [];
    const before = await Promise.all(ids.map((id) => billingAuditState(tx, id)));
    await tx.query(
      `UPDATE payment_requests
          SET status = 'expired', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE status = 'pending' AND id IN (${ids.map(() => '?').join(',')})`,
      [SYSTEM_ACTOR, ...ids]);
    for (let k = 0; k < ids.length; k += 1) {
      await recordPaymentOutcomeAudit(tx, ids[k], before[k], 'cleanup');
    }
    return rows;
  });
}

export interface BillingCleanupResult {
  expired: number;
  expired_unopened: number;
  expired_abandoned: number;
  reconciled: number;
  purchases_cancelled: number;
  carts_expired: number;
  drafts_expired: number;
  purchase_drafts_expired: number;
  pending_payments_expired: number;
  refunds_completed: number;
  refunds_failed: number;
}

/** The records a cleanup result counts as changed (#3009: every step selects what it changes). */
export function cleanupChangedCount(r: BillingCleanupResult): number {
  return r.expired + r.reconciled + r.purchases_cancelled + r.drafts_expired + r.purchase_drafts_expired
    + r.pending_payments_expired + r.refunds_completed + r.refunds_failed;
}

/** The scheduled (and plain manual) cleanup: every step, for the whole deployment. */
export async function runBillingCleanup(log: Log): Promise<BillingCleanupResult> {
  const u = unopenedWhere(null);
  const unopened = (await expireRequestsAudited(u.where, u.params)).length;

  const hours = abandonedRequestHours();
  // #2087: the provider is asked first. A request it reports as settled is
  // settled from its answer instead of being written off; one it still
  // reports pending is in `writeOff` and expires below as before; one it
  // could not be asked about stays pending for the next run. A request with
  // no provider payment id has nothing to ask and expires as before.
  const { reconciled, writeOff } = await reconcileAbandonedRequests(hours, log);
  const a = abandonedWhere(hours, writeOff, null);
  const abandoned = (await expireRequestsAudited(a.where, a.params)).length;

  // #1121 stage 2: a product purchase whose payment is over has to stop being
  // `pending_payment`, or its UNIQUE pending key blocks the member from ever
  // buying that Product again. Keyed on the request's status — including the
  // rows just expired above — so there is no second definition of when an
  // attempt is finished.
  const purchasesCancelled = await cancelAbandonedPurchases();

  // #3274: a cart (purchase) past its two hours is expired as a whole — its Product Set Draft and
  // its one-time lines together — re-checked under its locks, so one changed or paid in between survives.
  const cartsExpired = await expireCarts();
  // #3307 stage 3 / #3865: a checkout not paid within 24 hours of its Billing Event's deadline
  // (`billing_events.expires_at`) expires — a Product Set's or a standalone purchase's — reading
  // *Expired 24h*.
  const pendingExpired = await expireDueCheckouts(log);
  // #2480 follow-up: a provider refund left pending is settled from the provider's own record.
  const refunds = await reconcilePendingProviderRefunds(log);

  const expired = unopened + abandoned;
  log.info(
    { expired, unopened, abandoned, reconciled, abandonedAfterHours: hours, purchasesCancelled },
    'payment_requests cleanup: expired rows',
  );
  return {
    expired,
    expired_unopened: unopened,
    expired_abandoned: abandoned,
    reconciled,
    purchases_cancelled: purchasesCancelled,
    carts_expired: cartsExpired.carts,
    drafts_expired: cartsExpired.productSets,
    purchase_drafts_expired: cartsExpired.lines.length,
    pending_payments_expired: pendingExpired,
    refunds_completed: refunds.completed,
    refunds_failed: refunds.failed,
  };
}

/** Gym and member names for report rows, read once each. */
class NameCache {
  private gyms = new Map<string, string | null>();
  private members = new Map<number, string | null>();

  async gym(id: string): Promise<string | null> {
    if (!this.gyms.has(id)) {
      const { rows } = await db.query<{ name: string }>('SELECT name FROM gyms WHERE id = ?', [id]);
      this.gyms.set(id, rows[0]?.name ?? null);
    }
    return this.gyms.get(id) ?? null;
  }

  async member(id: number | null): Promise<string | null> {
    if (id == null) return null;
    if (!this.members.has(id)) {
      const { rows } = await db.query<{ name: string }>('SELECT name FROM members WHERE id = ?', [id]);
      this.members.set(id, rows[0]?.name ?? null);
    }
    return this.members.get(id) ?? null;
  }
}

const num = (v: string | number | null | undefined): number | null => (v == null ? null : Number(v));

export interface BillingCleanupDiagnosis extends BillingCleanupResult { mode: string; examined: number; updated: number }

/**
 * #3808 stage 7: the Debug / Sandbox run of the cleanup. Every step takes its own selection,
 * limited to the gym scope in the query, and writes one report row per record it evaluated —
 * a payment request, a purchase, a cart, a Pending Payment checkout or a refunded payment.
 *
 * Debug runs the steps exactly as the scheduled run does (the provider is asked, records are
 * expired, settled and cancelled under their locks) and reports what each did. Sandbox runs the
 * same selections and has no write path and no provider call: a request or checkout whose fate
 * depends on the provider's answer is reported as one the run would ask about, and a purchase is
 * counted as abandoned when a request the earlier steps would expire is its payment.
 */
export async function diagnoseBillingCleanup(options: JobRunOptions, report: JobReport, log: Log): Promise<BillingCleanupDiagnosis> {
  const sandbox = options.mode === 'sandbox';
  const gymId = options.gymId;
  const names = new NameCache();
  let examined = 0;
  let updated = 0;
  const add = async (row: {
    gym_id: string; member_id: number | null; entity_name: string; entity_id: number | string;
    related_entity_name?: string | null; related_entity_id?: number | string | null;
    process_status: JobReportProcessStatus; amount: number | null;
    provider_status?: string | null; provider_message?: string | null; internal_message: string;
  }) => {
    examined += 1;
    if (row.process_status === 'processed') updated += 1;
    await report.add({
      gym_id: row.gym_id,
      gym_name: await names.gym(row.gym_id),
      member_id: row.member_id,
      member_name: await names.member(row.member_id),
      entity_name: row.entity_name,
      entity_id: row.entity_id,
      related_entity_name: row.related_entity_name ?? null,
      related_entity_id: row.related_entity_id ?? null,
      process_status: row.process_status,
      amount: row.amount,
      provider_status: row.provider_status ?? null,
      provider_message: row.provider_message ?? null,
      internal_message: row.internal_message,
    });
  };
  const requestRow = (r: ExpirableRequestRow, message: string, status: JobReportProcessStatus = 'processed') => add({
    gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
    related_entity_name: r.billing_event_id != null ? 'Billing Event' : null, related_entity_id: r.billing_event_id,
    process_status: status, amount: num(r.amount), internal_message: message,
  });

  const hours = abandonedRequestHours();
  const result: BillingCleanupResult = {
    expired: 0, expired_unopened: 0, expired_abandoned: 0, reconciled: 0, purchases_cancelled: 0,
    carts_expired: 0, drafts_expired: 0, purchase_drafts_expired: 0, pending_payments_expired: 0,
    refunds_completed: 0, refunds_failed: 0,
  };

  // 1. Never-opened checkout links.
  const u = unopenedWhere(gymId);
  const unopened = sandbox ? await selectExpirableRequests(u.where, u.params) : await expireRequestsAudited(u.where, u.params);
  for (const r of unopened) {
    await requestRow(r, `${sandbox ? 'Would expire' : 'Expired'}: the checkout link was never opened before its deadline`);
  }
  result.expired_unopened = unopened.length;

  // 2. Opened requests past the abandonment window: the provider is asked first.
  let writeOff: number[] = [];
  if (sandbox) {
    for (const r of await selectAbandonedForReconcile(hours, gymId)) {
      await add({
        gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
        process_status: 'processed', amount: num(r.amount),
        internal_message: `Would ask the provider (not asked in a Sandbox): settled from its answer, or expired if it reports no outcome (opened, pending more than ${hours} h)`,
      });
    }
  } else {
    const rec = await reconcileAbandonedRequests(hours, log, {
      gymId,
      onOutcome: async (r, outcome) => {
        // A request written off is reported when step 3 expires it.
        if (outcome.result === 'write_off') return;
        await add({
          gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
          process_status: outcome.result === 'settled' ? 'processed' : 'skipped', amount: num(r.amount),
          provider_status: outcome.providerStatus,
          provider_message: outcome.result === 'kept' ? outcome.error ?? null : null,
          internal_message: outcome.result === 'settled'
            ? 'Settled from the provider\'s answer instead of being expired'
            : 'Left pending: the provider could not be asked or reports it still in flight; retried next run',
        });
      },
    });
    result.reconciled = rec.reconciled;
    writeOff = rec.writeOff;
  }

  // 3. Opened and abandoned requests the provider has no outcome for (or no payment to ask about).
  const a = abandonedWhere(hours, writeOff, gymId);
  const abandoned = sandbox ? await selectExpirableRequests(a.where, a.params) : await expireRequestsAudited(a.where, a.params);
  for (const r of abandoned) {
    const why = writeOff.includes(Number(r.id))
      ? 'the provider reports no outcome'
      : 'no provider payment to ask about';
    await requestRow(r, `${sandbox ? 'Would expire' : 'Expired'}: opened and abandoned for more than ${hours} h, ${why}`);
  }
  result.expired_abandoned = abandoned.length;
  result.expired = result.expired_unopened + result.expired_abandoned;

  // 4. Purchases whose payment is over.
  const purchaseRow = (p: { id: number; gym_id: string; member_id: number | null; product_name: string | null; amount: string | number | null; payment_request_id: number }, message: string) => add({
    gym_id: p.gym_id, member_id: num(p.member_id), entity_name: p.product_name ?? 'Purchase', entity_id: p.id,
    related_entity_name: 'Payment request', related_entity_id: p.payment_request_id,
    process_status: 'processed', amount: num(p.amount), internal_message: message,
  });
  if (sandbox) {
    const over = [...unopened, ...abandoned].map((r) => Number(r.id));
    const purchases = await selectAbandonedPurchases(db, { gymId, alsoRequestIds: over });
    for (const p of purchases) await purchaseRow(p, 'Would cancel: its payment is over (expired or failed)');
    result.purchases_cancelled = purchases.length;
  } else {
    result.purchases_cancelled = await cancelAbandonedPurchases(db, {
      gymId, onCancelled: (p) => purchaseRow(p, 'Cancelled: its payment is over (expired or failed)'),
    });
  }

  // 5. Carts past their two hours, expired as a whole.
  for (const c of await selectExpiredCarts(gymId)) {
    const base = { gym_id: c.gym_id, member_id: num(c.owner_member_id), entity_name: c.name ?? 'Cart', entity_id: c.id };
    if (sandbox) {
      const { rows } = await db.query<{ draft_sets: number; cart_lines: number }>(
        `SELECT (SELECT COUNT(*) FROM product_sets WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart') AS draft_sets,
                (SELECT COUNT(*) FROM product_session_snapshots WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart' AND source_id IS NOT NULL)
              + (SELECT COUNT(*) FROM product_oneoff_snapshots WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart' AND source_id IS NOT NULL) AS cart_lines`,
        [c.gym_id, c.id, c.gym_id, c.id, c.gym_id, c.id]);
      const sets = Number(rows[0]?.draft_sets ?? 0);
      const lines = Number(rows[0]?.cart_lines ?? 0);
      await add({ ...base, process_status: 'processed', amount: null,
        internal_message: `Would expire the cart: ${sets} Product Set Draft(s) and ${lines} one-time line(s)` });
      result.carts_expired += 1;
      result.drafts_expired += sets;
      result.purchase_drafts_expired += lines;
      continue;
    }
    let one;
    try {
      one = await db.transaction((tx) => expireCartInTx(tx, c.gym_id, Number(c.id)));
    } catch (err) {
      await add({ ...base, process_status: 'failed', amount: null, internal_message: `Failed: ${(err as Error).message}` });
      continue;
    }
    if (!one.expired) {
      await add({ ...base, process_status: 'skipped', amount: null, internal_message: 'Skipped: the cart was changed, paid or emptied in between' });
      continue;
    }
    result.carts_expired += 1;
    result.drafts_expired += one.productSets;
    result.purchase_drafts_expired += one.lines.length;
    await add({ ...base, process_status: 'processed', amount: null,
      internal_message: `Expired the cart: ${one.productSets} Product Set Draft(s) and ${one.lines.length} one-time line(s)` });
  }

  // 6. Checkouts past their 24-hour deadline (#3865: due Billing Events, `expires_at`).
  const eventRow = (e: { id: number; gym_id: string; member_id: number | null; product_set_id: number | null; amount: string | number | null }, status: JobReportProcessStatus, message: string) => add({
    gym_id: e.gym_id, member_id: num(e.member_id), entity_name: 'Billing Event', entity_id: e.id,
    related_entity_name: e.product_set_id != null ? 'Product Set' : null, related_entity_id: e.product_set_id,
    process_status: status, amount: num(e.amount), internal_message: message,
  });
  if (sandbox) {
    const events = await selectDueCheckoutEvents(gymId);
    for (const e of events) {
      await eventRow(e, 'processed', 'Would ask the provider about its attempts (not asked in a Sandbox), then expire the checkout (Expired 24h) unless a payment settled or is still in flight');
    }
    result.pending_payments_expired = events.length;
  } else {
    result.pending_payments_expired = await expireDueCheckouts(log, {
      gymId,
      onOutcome: (e, out) => out.kind === 'expired'
        ? eventRow(e, 'processed', 'Expired the checkout (Expired 24h): its Billing Event, open attempts and linked purchases closed')
        : eventRow(e, 'skipped', `Skipped: ${out.kind.replace(/_/g, ' ')}`),
    });
  }

  // 7. Provider refunds left pending.
  if (sandbox) {
    for (const o of await selectPendingRefundOriginals(gymId)) {
      await add({
        gym_id: o.gym_id, member_id: num(o.member_id), entity_name: 'Refunded payment', entity_id: o.id,
        related_entity_name: 'Billing Event', related_entity_id: o.billing_event_id,
        process_status: 'processed', amount: num(o.pending_amount),
        internal_message: 'Would ask the provider for the refunded total (not asked in a Sandbox) and complete the pending refunds it covers',
      });
    }
  } else {
    const refunds = await reconcilePendingProviderRefunds(log, {
      gymId,
      onOutcome: (o, out) => add({
        gym_id: o.gym_id, member_id: num(o.member_id), entity_name: 'Refunded payment', entity_id: o.id,
        related_entity_name: 'Billing Event', related_entity_id: o.billing_event_id,
        process_status: out.completed + out.failed > 0 ? 'processed' : 'skipped', amount: num(o.pending_amount),
        provider_status: out.providerStatus, provider_message: out.error ?? null,
        internal_message: out.completed + out.failed > 0
          ? `Settled from the provider's record: ${out.completed} refund(s) completed, ${out.failed} failed`
          : 'Left pending: not yet covered by the provider\'s refunded total, or the provider could not be asked',
      }),
    });
    result.refunds_completed = refunds.completed;
    result.refunds_failed = refunds.failed;
  }

  return { ...result, mode: options.mode ?? 'ordinary', examined, updated };
}
