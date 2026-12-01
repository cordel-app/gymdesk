import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { promotionExpiryWhereSql } from '../domain/promotionLifecycle';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildJobMetrics } from '../domain/jobRuns';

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
