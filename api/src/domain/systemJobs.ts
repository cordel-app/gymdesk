/**
 * #3471: the system jobs Cordel → Jobs lists, and how each one is started.
 *
 * One entry per job of `JOB_RUN_JOBS` (`domain/jobRuns.ts`, the history's own list):
 * the internal route the scheduler (GitHub Actions, through the admin relay) already
 * calls, the environment variable holding the secret that route compares, and whether
 * a superadmin may start it from the application.
 *
 * A manual run is the scheduled run, started earlier: the API calls the job's own
 * internal route with the server-held secret (`api/system-job-trigger.ts`), so the
 * route's guards (#780's once-per-UTC-day rule, the overlap 429) apply and the run
 * writes its row in the history the scheduler's runs write. Nothing here runs a job.
 *
 * #3566: every job may be started from the application, the billing run included.
 * A manual billing run is told so (`MANUAL_RUN_HEADER`) and is then not refused
 * because a scheduled run already completed that UTC date — the overlap guard and
 * the per-event duplicate-charge safeguards still apply (`api/billing.ts`).
 */
import { JOB_RUN_JOBS, type JobRunJob } from './jobRuns';

export interface SystemJob {
  job: JobRunJob;
  /** The internal route the scheduler calls (POST). */
  path: string;
  /** The env variable whose value the route compares with `X-Internal-Secret`. */
  secretEnv: 'BILLING_INTERNAL_SECRET' | 'RECURRING_BOOKINGS_INTERNAL_SECRET' | 'BOOKING_REMINDERS_INTERNAL_SECRET';
  /** Whether the application may start it. */
  manual: boolean;
  /**
   * #3652: the UTC cron expressions the scheduler fires the job on, copied from the
   * `schedule:` of the workflow that calls `path` (`.github/workflows/`); empty for a
   * job no workflow schedules. `system-jobs.unit.test.ts` fails when the two differ,
   * so the Jobs tab never shows a cadence the scheduler does not run.
   */
  schedule: readonly string[];
}

export const SYSTEM_JOBS: readonly SystemJob[] = [
  { job: 'billing_run', path: '/billing/run', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'] },
  { job: 'recurring_bookings', path: '/recurring-bookings/run', secretEnv: 'RECURRING_BOOKINGS_INTERNAL_SECRET', manual: true, schedule: ['0 3 * * *'] },
  { job: 'billing_cleanup', path: '/billing/cleanup', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'] },
  { job: 'promotion_lifecycle', path: '/promotion-lifecycle/run', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'] },
  { job: 'plan_allowance_renewals', path: '/plan-allowance-renewals/run', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['37 4 * * *', '37 10 * * *'] },
  { job: 'booking_reminders', path: '/booking-reminders/run', secretEnv: 'BOOKING_REMINDERS_INTERNAL_SECRET', manual: true, schedule: ['*/15 * * * *'] },
  { job: 'assignment_lifecycle', path: '/assignment-lifecycle/run', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'] },
  { job: 'billing_window_maintenance', path: '/billing/maintain-window', secretEnv: 'BILLING_INTERNAL_SECRET', manual: true, schedule: ['23 5 * * *'] },
];

/**
 * #3566: the header the in-process trigger (`callJobRoute()`) sets on a manual start.
 * It only lifts the once-per-UTC-day rule of the billing run; the route still compares
 * the secret, and the admin relay does not forward it, so the scheduler cannot send it.
 */
export const MANUAL_RUN_HEADER = 'x-job-trigger';
export const MANUAL_RUN_HEADER_VALUE = 'manual';

export function systemJobOf(job: string): SystemJob | null {
  return SYSTEM_JOBS.find((j) => j.job === job) ?? null;
}

/** Every job in the history's list is registered here, and nothing else. */
export function registryMatchesHistory(): boolean {
  return SYSTEM_JOBS.length === JOB_RUN_JOBS.length
    && JOB_RUN_JOBS.every((j) => SYSTEM_JOBS.some((s) => s.job === j));
}

export type ManualRunRefusal = 'unknown_job' | 'manual_run_not_supported' | 'not_configured';

/** Whether a job may be started now; the secret's presence is the caller's to pass. */
export function manualRunRefusal(job: string, secretConfigured: boolean): ManualRunRefusal | null {
  const entry = systemJobOf(job);
  if (!entry) return 'unknown_job';
  if (!entry.manual) return 'manual_run_not_supported';
  if (!secretConfigured) return 'not_configured';
  return null;
}
