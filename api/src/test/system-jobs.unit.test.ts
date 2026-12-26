// #3471 — the job registry is the history's list, and only the billing run refuses a button.
import { describe, expect, it } from 'vitest';
import { SYSTEM_JOBS, isJobDue, manualRunRefusal, registryMatchesHistory, timedJobs } from '../domain/systemJobs';

describe('system job registry (#3471)', () => {
  it('registers exactly the jobs the history knows', () => {
    expect(registryMatchesHistory()).toBe(true);
  });

  it('every route is an internal run route', () => {
    for (const j of SYSTEM_JOBS) expect(j.path).toMatch(/^\/(billing|recurring-bookings|promotion-lifecycle|plan-allowance-renewals|assignment-lifecycle|booking-reminders|alerts-retention|payment-transactions|calendar-event-cleanup|verifactu-submission|service-reservation-conversion|personal-data-retention)\//);
  });

  it('decides a manual start', () => {
    expect(manualRunRefusal('billing_cleanup', true)).toBeNull();
    expect(manualRunRefusal('billing_cleanup', false)).toBe('not_configured');
    expect(manualRunRefusal('billing_run', true)).toBeNull(); // #3566
    expect(manualRunRefusal('drop_tables', true)).toBe('unknown_job');
  });
});

describe('the jobs the API times itself', () => {
  it('are the ones declared every 15 minutes, never one that charges', () => {
    expect(timedJobs().map((j) => j.job).sort()).toEqual(
      ['booking_reminders', 'payment_transaction_reconcile', 'service_reservation_conversion']);
  });

  it('are due 15 minutes after their last run, or when they never ran', () => {
    expect(isJobDue(null)).toBe(true);
    expect(isJobDue(14 * 60)).toBe(false);
    expect(isJobDue(15 * 60 - 5)).toBe(true);
    expect(isJobDue(3 * 3600)).toBe(true);
  });
});

// #3652 — the schedule the Jobs tab shows is the one the workflows actually fire on.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS = join(__dirname, '../../../.github/workflows');

function workflowsCalling(path: string): { file: string; crons: string[] }[] {
  return readdirSync(WORKFLOWS)
    .filter((f) => f.endsWith('.yml'))
    .map((f) => ({ file: f, text: readFileSync(join(WORKFLOWS, f), 'utf8') }))
    .filter((w) => w.text.includes(`"$API_BASE_URL${path}"`))
    .map((w) => ({
      file: w.file,
      crons: [...w.text.matchAll(/^\s*-\s*cron:\s*'([^']+)'/gm)].map((m) => m[1]),
    }));
}

describe('system job schedules (#3652)', () => {
  it.each(SYSTEM_JOBS.map((j) => [j.job, j] as const))('%s declares its workflow\'s crons', (_job, j) => {
    const calling = workflowsCalling(j.path);
    const crons = [...new Set(calling.flatMap((w) => w.crons))].sort();
    expect([...j.schedule].sort()).toEqual(crons);
  });
});
