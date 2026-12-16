import { SYSTEM_ACTOR } from '../domain/auditActor';
import { db } from '../infra/db';
import { JobReport } from '../infra/job-run-log';
import { ORDINARY_RUN, type JobReportProcessStatus, type JobRunOptions } from '../domain/jobDiagnostics';
import type { JobMetricOutcome, JobMetrics } from '../domain/jobRuns';
import {
  billingCleanupDetails, emptyBillingCleanupTally,
  type BillingCleanupActionCounter, type BillingCleanupEntity,
} from '../domain/billingCleanupMetrics';
import { abandonedRequestHours } from '../domain/paymentRequestExpiry';
import { billingAuditState, recordPaymentOutcomeAudit } from './billing-event-audit';
import { cancelAbandonedPurchases, selectAbandonedPurchases } from './me-products';
import { expireCartInTx, selectExpiredCarts } from './cart-expiry';
import { expireDueCheckouts, selectDueCheckoutEvents } from './checkout-expiry';
import { reconcileAbandonedRequests, selectAbandonedForReconcile } from './payment-settlement';
import type { logger } from '../lib/logger';

type Log = typeof logger;

/**
 * `POST /billing/cleanup` (#789, #2087, #1121, #3274, #3307) — the steps, in the order the
 * route has always run them. Extracted by #3808 stage 7 so the Debug / Sandbox run takes the very
 * same selections (each step's own selector, narrowed to the gym scope in its query); since #4523
 * the scheduled run and both diagnostic runs are one code path, so they count with one definition.
 *
 * #4523: the job no longer settles provider refunds left pending; that is not a cleanup of an
 * abandoned checkout, and the 30-minute payment-transaction reconciliation (#4525) owns it.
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


/** What a cleanup run answers and stores: the per-entity outcomes, the action counters and `metrics` (#4523). */
export type BillingCleanupResult = Record<string, number | JobMetrics> & { metrics: JobMetrics };
export type BillingCleanupDiagnosis = Record<string, number | string | JobMetrics> & { metrics: JobMetrics; mode: string };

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

/** A report row's status for an item's outcome: a change is `processed`, the other two are themselves. */
function reportStatus(outcome: JobMetricOutcome): JobReportProcessStatus {
  return outcome === 'skipped' || outcome === 'failed' ? outcome : 'processed';
}

/** The scheduled (and plain manual) cleanup: every step, for the whole deployment. */
export async function runBillingCleanup(log: Log): Promise<BillingCleanupResult> {
  return executeBillingCleanup(ORDINARY_RUN, null, log);
}

/**
 * #3808 stage 7: the Debug / Sandbox run of the cleanup. Every step takes its own selection,
 * limited to the gym scope in the query, and writes one report row per record it evaluated —
 * a payment request, a purchase, a cart or a Pending Payment checkout.
 *
 * Debug runs the steps exactly as the scheduled run does (the provider is asked, records are
 * expired, settled and cancelled under their locks) and reports what each did. Sandbox runs the
 * same selections and has no write path and no provider call: a request or checkout whose fate
 * depends on the provider's answer is reported as one the run would ask about, and a purchase is
 * counted as abandoned when a request the earlier steps would expire is its payment. Sandbox counts
 * each record with the outcome the run would give it, so its metrics read like a real run's.
 */
export async function diagnoseBillingCleanup(options: JobRunOptions, report: JobReport, log: Log): Promise<BillingCleanupDiagnosis> {
  const result = await executeBillingCleanup(options, report, log);
  return { ...result, mode: options.mode ?? 'ordinary' };
}

/**
 * The cleanup's steps, shared by the scheduled run (`report` null: nothing is reported, no names
 * are read) and the Debug / Sandbox run. Each record a step evaluates is tallied once, under its
 * entity and one outcome (#4523, `domain/billingCleanupMetrics.ts`):
 *
 *  - a Payment Request expired or settled from the provider's answer is *updated*; one the provider
 *    could not be asked about is *failed*; one it reports still in flight, or one a webhook settled
 *    between the provider's answer and the write-off, is *skipped*;
 *  - a Purchase cancelled is *updated*, one moved off pending in between *skipped*;
 *  - an expired Cart is *deleted* (its emptied purchase row goes), and so is each Product Set Draft
 *    and Purchase Draft (one-time line) it held, each counted under its own entity; a Cart changed
 *    or paid in between is *skipped* and one whose expiry threw *failed* (its contents untouched,
 *    so not counted);
 *  - a Billing Event expired (Expired 24h) is *updated*; one a settled or in-flight payment kept is
 *    *skipped*, one whose expiry threw *failed*. The attempts and purchases its expiry closes are
 *    part of that one item, not items of their own.
 */
async function executeBillingCleanup(options: JobRunOptions, report: JobReport | null, log: Log): Promise<BillingCleanupResult> {
  const sandbox = options.mode === 'sandbox';
  const gymId = options.gymId;
  const names = new NameCache();
  const tally = emptyBillingCleanupTally();
  const actions: Record<BillingCleanupActionCounter, number> = {
    'Payment Requests expired': 0,
    'Payment Requests expired unopened': 0,
    'Payment Requests expired abandoned': 0,
    'Payment Requests reconciled': 0,
    'Purchases cancelled': 0,
    'Carts expired': 0,
    'Product Set Drafts expired': 0,
    'Purchase Drafts expired': 0,
    'Billing Events expired': 0,
  };
  const count = (entity: BillingCleanupEntity, outcome: JobMetricOutcome, n = 1) => { tally[entity][outcome] += n; };

  /** Tallies one item and, on a diagnostic run, reports it. */
  const item = async (entity: BillingCleanupEntity, outcome: JobMetricOutcome, row: {
    gym_id: string; member_id: number | null; entity_name: string; entity_id: number | string;
    related_entity_name?: string | null; related_entity_id?: number | string | null;
    amount: number | null; provider_status?: string | null; provider_message?: string | null; internal_message: string;
  }) => {
    count(entity, outcome);
    if (!report) return;
    await report.add({
      gym_id: row.gym_id,
      gym_name: await names.gym(row.gym_id),
      member_id: row.member_id,
      member_name: await names.member(row.member_id),
      entity_name: row.entity_name,
      entity_id: row.entity_id,
      related_entity_name: row.related_entity_name ?? null,
      related_entity_id: row.related_entity_id ?? null,
      process_status: reportStatus(outcome),
      amount: row.amount,
      provider_status: row.provider_status ?? null,
      provider_message: row.provider_message ?? null,
      internal_message: row.internal_message,
    });
  };
  const requestItem = (r: ExpirableRequestRow, outcome: JobMetricOutcome, message: string) => item('Payment Requests', outcome, {
    gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
    related_entity_name: r.billing_event_id != null ? 'Billing Event' : null, related_entity_id: r.billing_event_id,
    amount: num(r.amount), internal_message: message,
  });

  const hours = abandonedRequestHours();

  // 1. Never-opened checkout links.
  const u = unopenedWhere(gymId);
  const unopened = sandbox ? await selectExpirableRequests(u.where, u.params) : await expireRequestsAudited(u.where, u.params);
  for (const r of unopened) {
    await requestItem(r, 'updated', `${sandbox ? 'Would expire' : 'Expired'}: the checkout link was never opened before its deadline`);
  }
  actions['Payment Requests expired unopened'] = unopened.length;

  // 2. Opened requests past the abandonment window: the provider is asked first (#2087). A request
  //    it reports as settled is settled from its answer instead of being written off; one it still
  //    reports pending is in `writeOff` and expires in step 3, where it is counted; one it could not
  //    be asked about stays pending for the next run.
  let writeOff: number[] = [];
  if (sandbox) {
    for (const r of await selectAbandonedForReconcile(hours, gymId)) {
      await item('Payment Requests', 'updated', {
        gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
        amount: num(r.amount),
        internal_message: `Would ask the provider (not asked in a Sandbox): settled from its answer, or expired if it reports no outcome (opened, pending more than ${hours} h)`,
      });
    }
  } else {
    const rec = await reconcileAbandonedRequests(hours, log, {
      gymId,
      onOutcome: async (r, outcome) => {
        // A request written off is counted when step 3 expires it.
        if (outcome.result === 'write_off') return;
        const kept = outcome.result === 'kept';
        await item('Payment Requests', !kept ? 'updated' : outcome.error ? 'failed' : 'skipped', {
          gym_id: r.gym_id, member_id: num(r.member_id), entity_name: 'Payment request', entity_id: r.id,
          amount: num(r.amount),
          provider_status: outcome.providerStatus,
          provider_message: kept ? outcome.error ?? null : null,
          internal_message: !kept
            ? 'Settled from the provider\'s answer instead of being expired'
            : outcome.error
              ? 'Left pending: the provider could not be asked; retried next run'
              : 'Left pending: the provider reports it still in flight; retried next run',
        });
      },
    });
    actions['Payment Requests reconciled'] = rec.reconciled;
    writeOff = rec.writeOff;
  }

  // 3. Opened and abandoned requests the provider has no outcome for (or no payment to ask about).
  const a = abandonedWhere(hours, writeOff, gymId);
  const abandoned = sandbox ? await selectExpirableRequests(a.where, a.params) : await expireRequestsAudited(a.where, a.params);
  for (const r of abandoned) {
    const why = writeOff.includes(Number(r.id))
      ? 'the provider reports no outcome'
      : 'no provider payment to ask about';
    await requestItem(r, 'updated', `${sandbox ? 'Would expire' : 'Expired'}: opened and abandoned for more than ${hours} h, ${why}`);
  }
  // A written-off request a webhook settled in between was evaluated and left alone.
  const expiredIds = new Set(abandoned.map((r) => Number(r.id)));
  for (const id of writeOff.filter((w) => !expiredIds.has(Number(w)))) {
    const { rows } = await db.query<ExpirableRequestRow>(
      'SELECT id, gym_id, member_id, amount, billing_event_id FROM payment_requests WHERE id = ?', [id]);
    if (rows[0]) await requestItem(rows[0], 'skipped', 'Skipped: settled in between, no longer pending');
    else count('Payment Requests', 'skipped');
  }
  actions['Payment Requests expired abandoned'] = abandoned.length;
  const expired = unopened.length + abandoned.length;
  actions['Payment Requests expired'] = expired;

  // 4. Purchases whose payment is over (#1121 stage 2): a product purchase left `pending_payment`
  //    would block the member from buying that Product again. Keyed on the request's status —
  //    including the rows just expired above — so there is no second definition of when an
  //    attempt is finished.
  const purchaseItem = (outcome: JobMetricOutcome, p: { id: number; gym_id: string; member_id: number | null; product_name: string | null; amount: string | number | null; payment_request_id: number }, message: string) => item('Purchases', outcome, {
    gym_id: p.gym_id, member_id: num(p.member_id), entity_name: p.product_name ?? 'Purchase', entity_id: p.id,
    related_entity_name: 'Payment request', related_entity_id: p.payment_request_id,
    amount: num(p.amount), internal_message: message,
  });
  if (sandbox) {
    const over = [...unopened, ...abandoned].map((r) => Number(r.id));
    const purchases = await selectAbandonedPurchases(db, { gymId, alsoRequestIds: over });
    for (const p of purchases) await purchaseItem('updated', p, 'Would cancel: its payment is over (expired or failed)');
    actions['Purchases cancelled'] = purchases.length;
  } else {
    actions['Purchases cancelled'] = await cancelAbandonedPurchases(db, {
      gymId,
      onCancelled: (p) => purchaseItem('updated', p, 'Cancelled: its payment is over (expired or failed)'),
      onSkipped: (p) => purchaseItem('skipped', p, 'Skipped: no longer pending payment'),
    });
  }

  // 5. Carts past their two hours (#3274), expired as a whole — its Product Set Drafts and its
  //    one-time lines together — re-checked under their locks, so one changed or paid in between survives.
  for (const c of await selectExpiredCarts(gymId)) {
    const base = { gym_id: c.gym_id, member_id: num(c.owner_member_id), entity_name: c.name ?? 'Cart', entity_id: c.id, amount: null };
    let sets: number;
    let lines: number;
    if (sandbox) {
      const { rows } = await db.query<{ draft_sets: number; cart_lines: number }>(
        `SELECT (SELECT COUNT(*) FROM product_sets WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart') AS draft_sets,
                (SELECT COUNT(*) FROM product_session_snapshots WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart' AND source_id IS NOT NULL)
              + (SELECT COUNT(*) FROM product_oneoff_snapshots WHERE gym_id = ? AND purchase_id = ? AND status = 'in_cart' AND source_id IS NOT NULL) AS cart_lines`,
        [c.gym_id, c.id, c.gym_id, c.id, c.gym_id, c.id]);
      sets = Number(rows[0]?.draft_sets ?? 0);
      lines = Number(rows[0]?.cart_lines ?? 0);
      await item('Carts', 'deleted', { ...base, internal_message: `Would expire the cart: ${sets} Product Set Draft(s) and ${lines} one-time line(s)` });
    } else {
      let one;
      try {
        one = await db.transaction((tx) => expireCartInTx(tx, c.gym_id, Number(c.id)));
      } catch (err) {
        log.error({ purchaseId: c.id, err: (err as Error).message }, 'billing cleanup: cart expiry failed');
        await item('Carts', 'failed', { ...base, internal_message: `Failed: ${(err as Error).message}` });
        continue;
      }
      if (!one.expired) {
        await item('Carts', 'skipped', { ...base, internal_message: 'Skipped: the cart was changed, paid or emptied in between' });
        continue;
      }
      sets = one.productSets;
      lines = one.lines.length;
      await item('Carts', 'deleted', { ...base, internal_message: `Expired the cart: ${sets} Product Set Draft(s) and ${lines} one-time line(s)` });
    }
    count('Product Set Drafts', 'deleted', sets);
    count('Purchase Drafts', 'deleted', lines);
    actions['Carts expired'] += 1;
    actions['Product Set Drafts expired'] += sets;
    actions['Purchase Drafts expired'] += lines;
  }

  // 6. Checkouts past their 24-hour deadline (#3307 stage 3 / #3865: due Billing Events,
  //    `expires_at`) — a Product Set's or a standalone purchase's — reading *Expired 24h*.
  const eventItem = (outcome: JobMetricOutcome, e: { id: number; gym_id: string; member_id: number | null; product_set_id: number | null; amount: string | number | null }, message: string) => item('Billing Events', outcome, {
    gym_id: e.gym_id, member_id: num(e.member_id), entity_name: 'Billing Event', entity_id: e.id,
    related_entity_name: e.product_set_id != null ? 'Product Set' : null, related_entity_id: e.product_set_id,
    amount: num(e.amount), internal_message: message,
  });
  if (sandbox) {
    const events = await selectDueCheckoutEvents(gymId);
    for (const e of events) {
      await eventItem('updated', e, 'Would ask the provider about its attempts (not asked in a Sandbox), then expire the checkout (Expired 24h) unless a payment settled or is still in flight');
    }
    actions['Billing Events expired'] = events.length;
  } else {
    actions['Billing Events expired'] = await expireDueCheckouts(log, {
      gymId,
      onOutcome: (e, out) => out.kind === 'expired'
        ? eventItem('updated', e, 'Expired the checkout (Expired 24h): its Billing Event, open attempts and linked purchases closed')
        : eventItem('skipped', e, `Skipped: ${out.kind.replace(/_/g, ' ')}`),
      onFailed: (e, err) => eventItem('failed', e, `Failed: ${err.message}`),
    });
  }

  const result = billingCleanupDetails(tally, actions) as BillingCleanupResult;
  log.info(
    { expired, unopened: unopened.length, abandoned: abandoned.length, abandonedAfterHours: hours, metrics: result.metrics },
    'billing cleanup: done',
  );
  return result;
}
