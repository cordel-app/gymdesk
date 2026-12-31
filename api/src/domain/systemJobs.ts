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
import type { JobReportAmountKind } from './jobDiagnostics';

export interface SystemJob {
  job: JobRunJob;
  /** The internal route the scheduler calls (POST). */
  path: string;
  /** The env variable whose value the route compares with `X-Internal-Secret`. */
  secretEnv: 'INTERNAL_JOBS_SECRET';
  /** Whether the application may start it. */
  manual: boolean;
  /**
   * #3652: the UTC cron expressions the scheduler fires the job on, copied from the
   * `schedule:` of the workflow that calls `path` (`.github/workflows/`); empty for a
   * job no workflow schedules. `system-jobs.unit.test.ts` fails when the two differ,
   * so the Jobs tab never shows a cadence the scheduler does not run.
   */
  schedule: readonly string[];
  /**
   * The later times of `schedule` are only a second chance: once the job completed that UTC
   * day they do nothing and write no run, so only the first is expected (`domain/jobDelay.ts`).
   */
  oncePerDay?: true;
  /** It takes members' money, so the API never starts it by itself (`docs/decisions.md` #15). */
  charges?: true;
  /**
   * Its workflow is disabled in GitHub, so it is not reported as overdue and the API does not
   * start it by itself. Remove on enabling it.
   */
  paused?: true;
  /**
   * #3808: whether the job has a Debug / Sandbox path (`domain/jobDiagnostics.ts`), and what
   * its report's Amount column counts. `null` = the plain manual Play only, until the job's
   * own stage adds the path.
   */
  diagnostics: { amount: JobReportAmountKind } | null;
}

export const SYSTEM_JOBS: readonly SystemJob[] = [
  { job: 'billing_run', path: '/billing/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'], oncePerDay: true, charges: true, diagnostics: { amount: 'eur' } },
  { job: 'recurring_bookings', path: '/recurring-bookings/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 3 * * *'], diagnostics: { amount: 'count' } },
  { job: 'billing_cleanup', path: '/billing/cleanup', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'], diagnostics: { amount: 'eur' } },
  { job: 'promotion_lifecycle', path: '/promotion-lifecycle/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'], diagnostics: { amount: null } },
  { job: 'plan_allowance_renewals', path: '/plan-allowance-renewals/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['37 4 * * *', '37 10 * * *'], diagnostics: { amount: 'count' } },
  { job: 'booking_reminders', path: '/booking-reminders/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['*/15 * * * *'], diagnostics: { amount: null } },
  { job: 'assignment_lifecycle', path: '/assignment-lifecycle/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 6 * * *', '0 10 * * *'], diagnostics: { amount: null } },
  { job: 'billing_window_maintenance', path: '/billing/maintain-window', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['23 5 * * *'], diagnostics: { amount: 'eur' } },
  // #3804: deletes members' alerts older than 30 days, daily.
  { job: 'alerts_retention_cleanup', path: '/alerts-retention/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 22 * * 0'], diagnostics: { amount: null } },
  // #4525: reads pending payment transactions back from MONEI, every 30 minutes.
  { job: 'payment_transaction_reconcile', path: '/payment-transactions/reconcile', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['*/15 * * * *'], diagnostics: null },
  // #4498: stores ended events' execution status (completed / not_used) and deletes events
  // that ended more than two years ago, hourly. No Debug / Sandbox path yet.
  { job: 'calendar_event_cleanup', path: '/calendar-event-cleanup/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['0 23 * * 0'], diagnostics: null },
  // #4528: submits pending VERI*FACTU records to the AEAT, nightly (until then, inside the
  // 15-minute booking reminder run). Sandbox sends nothing to the AEAT.
  { job: 'verifactu_submission', path: '/verifactu-submission/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['13 1 * * *'], paused: true, diagnostics: { amount: null } },
  // #4529: converts the Professional Service reservations of started events into consumptions,
  // every 15 minutes (until then, inside the booking reminder run). Sandbox writes nothing.
  { job: 'service_reservation_conversion', path: '/service-reservation-conversion/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['*/15 * * * *'], diagnostics: { amount: null } },
  // #4783: removes the personal data of Members and Staff deleted long ago, nightly. Off until
  // PERSONAL_DATA_RETENTION_ENABLED; a Sandbox evaluates the records either way.
  { job: 'personal_data_retention', path: '/personal-data-retention/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['17 2 * * *'], diagnostics: { amount: null } },
  // #4886: creates the draft expenses of the recurring expenses due, daily. Just after midnight UTC,
  // when every time zone is on the date it generates for. No Debug / Sandbox path yet.
  { job: 'recurring_expense_generation', path: '/recurring-expense-generation/run', secretEnv: 'INTERNAL_JOBS_SECRET', manual: true, schedule: ['11 0 * * *'], diagnostics: null },
];

/**
 * #3566: the header the in-process trigger (`callJobRoute()`) sets on a manual start.
 * It only lifts the once-per-UTC-day rule of the billing and recurring booking runs (#4567); the route still compares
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

/** The jobs the API starts by itself (`api/job-timer.ts`), the most frequent first. */
export function timedJobs(): SystemJob[] {
  const jobs = SYSTEM_JOBS.filter((j) => !j.charges && !j.paused);
  const often = (j: SystemJob) => j.schedule.some((cron) => cron.startsWith('*/'));
  return [...jobs.filter(often), ...jobs.filter((j) => !often(j))];
}

export type ManualRunRefusal = 'unknown_job' | 'manual_run_not_supported' | 'not_configured' | 'diagnostics_not_supported';

/** Whether a job may be started now; the secret's presence is the caller's to pass. */
export function manualRunRefusal(
  job: string,
  secretConfigured: boolean,
  diagnostic = false,
): ManualRunRefusal | null {
  const entry = systemJobOf(job);
  if (!entry) return 'unknown_job';
  if (!entry.manual) return 'manual_run_not_supported';
  if (diagnostic && !entry.diagnostics) return 'diagnostics_not_supported';
  if (!secretConfigured) return 'not_configured';
  return null;
}
