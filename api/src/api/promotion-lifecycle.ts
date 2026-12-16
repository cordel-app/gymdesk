import { Router, Request, Response } from 'express';
import { db, type Tx } from '../infra/db';
import {
  LIFECYCLE_JOB_STATUSES,
  promotionExpiryWhereSql,
  promotionLifecycleAction,
  promotionReactivationWhereSql,
  type PromotionLifecycleAction,
} from '../domain/promotionLifecycle';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';

/**
 * #900: the scheduled sweep that moves a Promotion past its End Date to
 * `expired` — and, since #4526, an `expired` Promotion whose End Date was moved
 * past today back to `active`.
 *
 * **Its unit of work is one Promotion (#4526).** Every `active` or `expired`
 * Promotion (`LIFECYCLE_JOB_STATUSES`; one gym's when a diagnostic run is
 * scoped) is evaluated and lands in exactly one standard counter: `updated` when
 * it is expired or reactivated, `skipped` when it is left as it is. `processed`
 * is their sum — the Promotions evaluated, never members or actions — and
 * `inactive` / `deleted` Promotions are outside the job: not read, not counted.
 *
 * System-wide, like the other scheduled jobs: it walks every gym's Promotions in
 * one statement and is authenticated by the `X-Internal-Secret` header rather
 * than a Clerk session, which is why it is mounted outside `tenantContext`
 * (`app.ts`) instead of living on the tenant-scoped `/promotions` router. A
 * timer inside the API process would run once per replica; "no new
 * infrastructure" is this codebase's standing answer to that (see
 * `recurring-bookings.ts`), so the trigger is the same GitHub Actions workflow
 * that already calls `POST /billing/run` and `POST /billing/cleanup`.
 *
 * **It shares `INTERNAL_JOBS_SECRET`.** The secret identifies *the scheduler*,
 * and every internal job route (billing, bookings, reminders, lifecycle…) takes
 * that one: they are the same API, so a secret per job would be more to
 * provision and rotate (#783) for no separation of blast radius.
 *
 * **Execution history (#1996)** is `job_run_log`, one row per invocation, written
 * by `startJobRun()`/`finishJobRun()`; it guards nothing.
 *
 * **No run log.** `claimRun()`/`finishRun()` (#780) exist because the billing
 * and recurring-booking runs must not overlap and must run once a day; this one
 * has no provider call, no money and no per-member work, and a second run the
 * same day is a no-op by construction (§2): an expired Promotion no longer
 * matches the expiry rule and a reactivated one no longer matches the
 * reactivation rule, so both are `skipped` the next time. A concurrent run is
 * serialised by the row locks its transaction takes on the candidates.
 *
 * **No audit rows.** `recordAudit()` needs `req.tenantCtx` and returns early
 * without it, and there is no system actor to attribute this to — the same
 * reason the nightly billing run records its work as `billing_events` rather
 * than audit entries. The run's own log line carries the count, and each
 * Promotion's `ends_at` is the explanation of why it moved.
 */
export const promotionLifecycleRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/**
 * POST /promotion-lifecycle/run
 * Expires every `active` Promotion whose End Date has passed and reactivates
 * every `expired` one whose End Date is later than today (#4526).
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ expired, reactivated }`; `expired` is the counter the workflow reads.
 *
 * Only `lifecycle_status` is written (§8): the dates, the Billing & Duration
 * months, the benefit sections, the targeted Membership Plans and every
 * `user_membership_promotions` application a member already carries are
 * untouched — an application's own snapshot is what prices it (#635 §16), so a
 * Promotion expiring changes nothing about the assignments already on it. What
 * it does change is what new assignments may be given: every apply path
 * requires `lifecycle_status = 'active'`, so an expired Promotion is refused
 * there (§7) exactly as an inactive one is.
 */
promotionLifecycleRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const jobRunId = await startJobRun('promotion_lifecycle');
  try {
    const outcomes = await evaluateAndApply({ sandbox: false, gymId: null });
    const { expired, reactivated, metrics } = summarise(outcomes);
    req.log.info({ expired, reactivated }, 'promotion lifecycle sweep: expired and reactivated promotions');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { expired, reactivated, metrics } });
    res.json({ expired, reactivated });
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'promotion lifecycle sweep failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

interface PromotionCandidate {
  id: number;
  name: string;
  gym_id: string;
  gym_name: string | null;
  lifecycle_status: string;
  ends_at: unknown;
  expires: number;
  reactivates: number;
}

/** One evaluated Promotion and the action its row called for. */
interface PromotionOutcome {
  row: PromotionCandidate;
  action: PromotionLifecycleAction;
}

function endDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Moves the locked Promotions whose ids are given to `status`. The rule's own predicate is
 * repeated in the `WHERE`, so the write can never move a row the rule does not select.
 */
async function moveTo(tx: Tx, ids: number[], status: 'expired' | 'active', whereSql: string): Promise<void> {
  if (ids.length === 0) return;
  await tx.query(
    `UPDATE promotions p
        SET p.lifecycle_status = ?,
            p.modified_at = UTC_TIMESTAMP(),
            p.modified_by = ?
      WHERE p.id IN (${ids.map(() => '?').join(', ')}) AND ${whereSql}`,
    [status, SYSTEM_ACTOR, ...ids],
  );
}

/**
 * #4526: the one evaluation both the scheduled run and a Debug / Sandbox run go through. It
 * reads every in-scope Promotion with the two rule flags, then — outside Sandbox, in one
 * transaction with the candidates locked — expires and reactivates the ones the flags name.
 * Sandbox runs the same SELECT and has no write path at all, rather than a write rolled back.
 */
async function evaluateAndApply(opts: { sandbox: boolean; gymId: string | null }): Promise<PromotionOutcome[]> {
  const statuses = LIFECYCLE_JOB_STATUSES.map((s) => `'${s}'`).join(', ');
  const scope = opts.gymId ? 'AND p.gym_id = ?' : '';
  const scopeParams = opts.gymId ? [opts.gymId] : [];
  const select = `SELECT p.id, p.name, p.gym_id, g.name AS gym_name, p.lifecycle_status, p.ends_at,
                         (${promotionExpiryWhereSql('p')}) AS expires,
                         (${promotionReactivationWhereSql('p')}) AS reactivates
                    FROM promotions p
                    JOIN gyms g ON g.id = p.gym_id
                   WHERE p.lifecycle_status IN (${statuses}) ${scope}
                   ORDER BY g.name, p.id`;

  if (opts.sandbox) {
    const { rows } = await db.query<PromotionCandidate>(select, scopeParams);
    return rows.map((row) => ({ row, action: promotionLifecycleAction(row) }));
  }

  // The candidates are locked for the whole transaction, so the flags read with them are
  // what the writes below act on: no other writer can move one in between.
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<PromotionCandidate>(`${select} FOR UPDATE OF p`, scopeParams);
    const outcomes = rows.map((row) => ({ row, action: promotionLifecycleAction(row) }));
    const idsFor = (a: PromotionLifecycleAction) => outcomes.filter((o) => o.action === a).map((o) => Number(o.row.id));
    await moveTo(tx, idsFor('expire'), 'expired', promotionExpiryWhereSql('p'));
    await moveTo(tx, idsFor('reactivate'), 'active', promotionReactivationWhereSql('p'));
    return outcomes;
  });
}

/** The counters of a run: each evaluated Promotion is `updated` (moved) or `skipped` (left as it is). */
function summarise(outcomes: PromotionOutcome[]) {
  let expired = 0;
  let reactivated = 0;
  for (const o of outcomes) {
    if (o.action === 'expire') expired += 1;
    else if (o.action === 'reactivate') reactivated += 1;
  }
  const updated = expired + reactivated;
  const metrics = buildOutcomeMetrics({ updated, skipped: outcomes.length - updated });
  return { expired, reactivated, metrics };
}

function reportMessage(o: PromotionOutcome, sandbox: boolean): string {
  const end = endDate(o.row.ends_at);
  if (o.action === 'expire') {
    return `${sandbox ? 'Would expire' : 'Expired'}: End Date ${end} has passed`;
  }
  if (o.action === 'reactivate') {
    return `${sandbox ? 'Would reactivate' : 'Reactivated'}: End Date ${end} is later than today`;
  }
  if (o.row.lifecycle_status === 'expired') {
    return end ? `Still expired: End Date ${end} is not later than today` : 'Still expired: no End Date';
  }
  return end ? `Still active: End Date ${end} has not passed` : 'Still active: no End Date';
}

/**
 * #3808: the Debug / Sandbox run. It evaluates exactly the Promotions the sweep considers —
 * every `active` and `expired` one (#4526), limited to the gym scope when one is given — and
 * writes one report row each: Processed for one expired or reactivated (or that would be),
 * Skipped for one left as it is.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('promotion_lifecycle', options);
  const report = new JobReport(jobRunId);
  try {
    const outcomes = await evaluateAndApply({ sandbox, gymId: options.gymId ?? null });

    for (const o of outcomes) {
      await report.add({
        gym_id: o.row.gym_id,
        gym_name: o.row.gym_name,
        member_id: null,
        member_name: null,
        entity_name: o.row.name,
        entity_id: o.row.id,
        related_entity_name: null,
        related_entity_id: null,
        process_status: o.action === 'none' ? 'skipped' : 'processed',
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: reportMessage(o, sandbox),
      });
    }
    await report.flush();

    const { expired, reactivated, metrics } = summarise(outcomes);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { expired, reactivated, metrics } });
    req.log.info({ expired, reactivated, mode: options.mode, gym: options.gymId }, 'promotion lifecycle diagnostic run');
    res.json({ expired, reactivated, mode: options.mode });
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'promotion lifecycle diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
