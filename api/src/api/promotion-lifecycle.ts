import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { promotionExpiryWhereSql } from '../domain/promotionLifecycle';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildJobMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';

/**
 * #900: the scheduled sweep that moves a Promotion past its End Date to
 * `expired`.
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
 * is a single idempotent `UPDATE` with no provider call, no money and no
 * per-member work, so a second run the same day is a no-op by construction
 * (§2) and a concurrent one is serialised by the row locks of that statement.
 * Reporting `expired` as a counter is what the workflow reads, the same way
 * `POST /billing/cleanup` reports its own.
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
 * Expires every `active` Promotion whose End Date has passed.
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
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
    const { rowCount: expired } = await db.query(
      `UPDATE promotions p
          SET p.lifecycle_status = 'expired',
              p.modified_at = UTC_TIMESTAMP(),
              p.modified_by = ?
        WHERE ${promotionExpiryWhereSql('p')}`,
      [SYSTEM_ACTOR],
    );

    // #3009: every promotion still `active` after the sweep was considered and left alone.
    const { rows: stillActive } = await db.query(
      `SELECT COUNT(*) AS n FROM promotions WHERE lifecycle_status = 'active'`,
    );
    const metrics = buildJobMetrics(Number(expired), Number(stillActive[0].n));

    req.log.info({ expired }, 'promotion lifecycle sweep: expired promotions past their end date');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { expired, metrics } });
    res.json({ expired });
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
  ends_at: unknown;
  expires: number;
}

function endDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * #3808: the Debug / Sandbox run. It evaluates exactly the Promotions the sweep considers —
 * every `active` one, limited to the gym scope when one is given — and writes one report row
 * each: Processed for one past its End Date, Skipped for one still running.
 *
 * Debug expires them in one transaction, locking the candidates first and expiring only
 * those the sweep's own predicate still selects, so the report says what was written.
 * Sandbox reads the same rows with the same predicate and writes no Promotion: it has no
 * write path at all, rather than a write rolled back.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('promotion_lifecycle', options);
  const report = new JobReport(jobRunId);
  try {
    const scope = options.gymId ? 'AND p.gym_id = ?' : '';
    const scopeParams = options.gymId ? [options.gymId] : [];
    const select = `SELECT p.id, p.name, p.gym_id, g.name AS gym_name, p.ends_at,
                           (${promotionExpiryWhereSql('p')}) AS expires
                      FROM promotions p
                      JOIN gyms g ON g.id = p.gym_id
                     WHERE p.lifecycle_status = 'active' ${scope}
                     ORDER BY g.name, p.id`;

    let candidates: PromotionCandidate[];
    if (sandbox) {
      candidates = (await db.query<PromotionCandidate>(select, scopeParams)).rows;
    } else {
      candidates = await db.transaction(async (tx) => {
        const { rows } = await tx.query<PromotionCandidate>(`${select} FOR UPDATE OF p`, scopeParams);
        const ids = rows.filter((r) => Number(r.expires) === 1).map((r) => r.id);
        if (ids.length > 0) {
          await tx.query(
            `UPDATE promotions p
                SET p.lifecycle_status = 'expired',
                    p.modified_at = UTC_TIMESTAMP(),
                    p.modified_by = ?
              WHERE p.id IN (${ids.map(() => '?').join(', ')}) AND ${promotionExpiryWhereSql('p')}`,
            [SYSTEM_ACTOR, ...ids],
          );
        }
        return rows;
      });
    }

    let expired = 0;
    for (const p of candidates) {
      const expires = Number(p.expires) === 1;
      if (expires) expired += 1;
      const end = endDate(p.ends_at);
      await report.add({
        gym_id: p.gym_id,
        gym_name: p.gym_name,
        member_id: null,
        member_name: null,
        entity_name: p.name,
        entity_id: p.id,
        related_entity_name: null,
        related_entity_id: null,
        process_status: expires ? 'processed' : 'skipped',
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: expires
          ? `${sandbox ? 'Would expire' : 'Expired'}: End Date ${end} has passed`
          : end ? `Still active: End Date ${end} has not passed` : 'Still active: no End Date',
      });
    }
    await report.flush();

    const metrics = buildJobMetrics(expired, candidates.length - expired);
    const details = { expired, metrics };
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details });
    req.log.info({ expired, mode: options.mode, gym: options.gymId }, 'promotion lifecycle diagnostic run');
    res.json({ expired, mode: options.mode });
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'promotion lifecycle diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
