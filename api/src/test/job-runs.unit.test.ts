import { describe, expect, it } from 'vitest';
import {
  buildJobMetrics, buildOutcomeMetrics, classifyJobRun, jobRunMetrics, normalizeJobRun, parseJobRunFilter, sumJobMetrics, utcIso,
} from '../domain/jobRuns';

describe('parseJobRunFilter (#1996)', () => {
  it('defaults to the first page with no filter', () => {
    expect(parseJobRunFilter({})).toEqual({
      ok: true,
      filter: { job: null, status: null, from: null, to: null, limit: 25, offset: 0 },
    });
  });
  it('widens the dates to the whole UTC day', () => {
    const r = parseJobRunFilter({ from: '2026-10-01', to: '2026-10-07' });
    expect(r.ok && r.filter).toMatchObject({ from: '2026-10-01 00:00:00', to: '2026-10-07 23:59:59' });
  });
  it('refuses unknown values', () => {
    expect(parseJobRunFilter({ job: 'x' }).ok).toBe(false);
    expect(parseJobRunFilter({ from: '2026-02-30' }).ok).toBe(false);
    expect(parseJobRunFilter({ limit: '1.5' }).ok).toBe(false);
  });
});

describe('normalizeJobRun (#1996)', () => {
  it('derives the duration and reads UTC datetimes', () => {
    const run = normalizeJobRun({
      source: 'job_run_log', source_id: 7, job: 'booking_reminders', status: 'completed',
      started_at: '2026-10-01 10:00:00', finished_at: '2026-10-01 10:00:05',
      http_status: 200, error_summary: null, details: '{"created":2}',
    });
    expect(run).toMatchObject({ id: 'job_run_log:7', duration_seconds: 5, details: { created: 2 } });
    expect(utcIso(new Date('2026-10-01T10:00:00Z'))).toBe('2026-10-01T10:00:00.000Z');
  });
  it('tolerates a missing or malformed details value', () => {
    const base = {
      source: 'job_run_log', source_id: 1, job: 'billing_cleanup', status: 'in_progress',
      started_at: '2026-10-01 10:00:00', finished_at: null, http_status: null, error_summary: null,
    };
    expect(normalizeJobRun({ ...base, details: null }).details).toEqual({});
    expect(normalizeJobRun({ ...base, details: '[1]' }).details).toEqual({});
    expect(normalizeJobRun({ ...base, details: '{bad' }).details).toEqual({});
  });
});

describe('classifyJobRun (#2156)', () => {
  it('a failed run is an Error whatever it stored', () => {
    expect(classifyJobRun('billing_cleanup', 'failed', {})).toEqual({ result: 'error', issues: [] });
  });
  it('a completed run with clean counters is a Success', () => {
    expect(classifyJobRun('billing_run', 'completed', { processed: 3, failed: 0 }).result).toBe('success');
    expect(classifyJobRun('promotion_lifecycle', 'completed', { expired: 0 }).result).toBe('success');
  });
  it('failed records, per-gym failures and a capped batch are Warnings', () => {
    expect(classifyJobRun('billing_run', 'completed', { processed: 3, failed: 1 }))
      .toEqual({ result: 'warning', issues: ['failed_records'] });
    expect(classifyJobRun('booking_reminders', 'completed', { created: 1, failures: [{ gym_id: 'g' }], capped: true }))
      .toEqual({ result: 'warning', issues: ['partial_failures', 'capped'] });
  });
  it('does not invent a result for history without counters, or for unfinished runs', () => {
    expect(classifyJobRun('billing_cleanup', 'completed', {}).result).toBeNull();
    expect(classifyJobRun('billing_cleanup', 'in_progress', { a: 1 }).result).toBeNull();
    expect(classifyJobRun('billing_cleanup', 'skipped', { a: 1 }).result).toBeNull();
  });
});

/** Six-counter metrics of a job whose outcomes are only updated and skipped. */
function m(processed: number, updated: number, skipped: number) {
  return { processed, created: 0, updated, skipped, failed: 0, deleted: 0 };
}

describe('standard outcome metrics (#3804)', () => {
  it('derives processed from all five outcomes, so the standard equation always holds', () => {
    const metrics = buildOutcomeMetrics({ created: 1, updated: 2, skipped: 3, failed: 4, deleted: 5 });
    expect(metrics).toEqual({ processed: 15, created: 1, updated: 2, skipped: 3, failed: 4, deleted: 5 });
    expect(buildOutcomeMetrics({ deleted: 7 })).toEqual({ processed: 7, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 7 });
    expect(buildOutcomeMetrics({ deleted: -2, failed: 1.9 })).toEqual({ processed: 1, created: 0, updated: 0, skipped: 0, failed: 1, deleted: 0 });
  });
  it('sums every outcome across categories', () => {
    expect(sumJobMetrics([buildOutcomeMetrics({ deleted: 2, failed: 1 }), buildJobMetrics(3, 1), buildOutcomeMetrics({ created: 4 })]))
      .toEqual({ processed: 11, created: 4, updated: 3, skipped: 1, failed: 1, deleted: 2 });
  });
  it('reads stored six-counter metrics, and an older three-counter row with the new outcomes as 0', () => {
    expect(jobRunMetrics('alerts_retention_cleanup', { metrics: buildOutcomeMetrics({ deleted: 9 }) }))
      .toEqual({ processed: 9, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 9 });
    expect(jobRunMetrics('alerts_retention_cleanup', { metrics: { processed: 4, updated: 4, skipped: 0 } }))
      .toEqual(m(4, 4, 0));
    // processed must equal the sum of all five outcomes.
    expect(jobRunMetrics('alerts_retention_cleanup', { metrics: { processed: 4, updated: 0, skipped: 0, deleted: 3 } })).toBeNull();
    expect(jobRunMetrics('alerts_retention_cleanup', { metrics: { processed: 4, updated: 0, skipped: 0, deleted: 'x' } })).toBeNull();
  });
  it('a completed run whose stored metrics count failed records is a Warning', () => {
    const details = { metrics: buildOutcomeMetrics({ deleted: 3, failed: 1 }) };
    expect(classifyJobRun('alerts_retention_cleanup', 'completed', details)).toEqual({ result: 'warning', issues: ['failed_records'] });
    expect(classifyJobRun('alerts_retention_cleanup', 'completed', { metrics: buildOutcomeMetrics({ deleted: 3 }) }).result).toBe('success');
  });
});

describe('job processing metrics (#3009)', () => {
  it('derives processed from updated + skipped, so the invariant always holds', () => {
    expect(buildJobMetrics(3, 2)).toEqual(m(5, 3, 2));
    expect(buildJobMetrics(0)).toEqual(m(0, 0, 0));
    expect(buildJobMetrics(4)).toEqual(m(4, 4, 0));
    expect(buildJobMetrics(0, 6)).toEqual(m(6, 0, 6));
  });
  it('aggregates the categories of one job', () => {
    expect(sumJobMetrics([buildJobMetrics(2, 1), buildJobMetrics(3), buildJobMetrics(0, 4)]))
      .toEqual(m(10, 5, 5));
  });
  it('reads the metrics a job stored, and rejects ones that break the invariant', () => {
    expect(jobRunMetrics('promotion_lifecycle', { expired: 1, metrics: { processed: 5, updated: 1, skipped: 4 } }))
      .toEqual(m(5, 1, 4));
    expect(jobRunMetrics('promotion_lifecycle', { metrics: { processed: 5, updated: 1, skipped: 1 } })).toBeNull();
  });
  it('derives the two nightly logs from their own counters and never estimates', () => {
    // #4522: a failed Billing Event is `failed`, never updated nor skipped.
    expect(jobRunMetrics('billing_run', { processed: 10, succeeded: 6, failed: 2, waived: 1 }))
      .toEqual({ processed: 10, created: 0, updated: 7, skipped: 1, failed: 2, deleted: 0 });
    // #4521: a recurring bookings run before migration 575 counted Members in `processed`
    // and booking occurrences in the rest; the two units do not reconcile, so no metrics.
    expect(jobRunMetrics('recurring_bookings', { processed: 8, created: 5, skipped: 2, failed: 1 })).toBeNull();
    expect(jobRunMetrics('recurring_bookings', { processed: 8, created: 5, updated: null, skipped: 2, failed: 1 })).toBeNull();
    // #3597: a run that stored `skipped` counts every other successful transition as updated.
    expect(jobRunMetrics('billing_run', { processed: 10, succeeded: 1, failed: 2, waived: 0, skipped: 3 }))
      .toEqual({ processed: 10, created: 0, updated: 5, skipped: 3, failed: 2, deleted: 0 });
    // #4522: a run since migration 576 stores the outcomes themselves; they must reconcile.
    expect(jobRunMetrics('billing_run', {
      processed: 10, succeeded: 4, failed: 2, waived: 0, skipped: 3, created: 0, updated: 5, deleted: 0,
    })).toEqual({ processed: 10, created: 0, updated: 5, skipped: 3, failed: 2, deleted: 0 });
    expect(jobRunMetrics('billing_run', {
      processed: 10, succeeded: 4, failed: 2, waived: 0, skipped: 3, created: 0, updated: 6, deleted: 0,
    })).toBeNull();
    expect(jobRunMetrics('billing_run', { processed: 2, succeeded: 0, waived: 0, failed: 1, skipped: 2 })).toBeNull();
    expect(jobRunMetrics('billing_run', { processed: 2, succeeded: 0, waived: 0, failed: 0, skipped: 5 })).toBeNull();
    expect(jobRunMetrics('billing_run', { processed: 2, succeeded: 5, waived: 0, failed: 0 })).toBeNull();
    expect(jobRunMetrics('promotion_lifecycle', { expired: 2 })).toBeNull();
  });
  it('reads a recurring bookings run since #4521 as booking-occurrence outcomes that reconcile', () => {
    expect(jobRunMetrics('recurring_bookings', { processed: 10, created: 4, updated: 2, skipped: 3, failed: 1, notified: 7 }))
      .toEqual({ processed: 10, created: 4, updated: 2, skipped: 3, failed: 1, deleted: 0 });
    // `notified` is a count of alerts, never an outcome; a total that does not add up is no metrics.
    expect(jobRunMetrics('recurring_bookings', { processed: 17, created: 4, updated: 2, skipped: 3, failed: 1, notified: 7 }))
      .toBeNull();
    // A skipped run (feature off, already completed, in progress) counts nothing.
    expect(jobRunMetrics('recurring_bookings', { processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, skipped_reason: 'feature_disabled' }))
      .toEqual({ processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 });
  });
  it('is reported on the normalized run', () => {
    const run = normalizeJobRun({
      source: 'job_run_log', source_id: 1, job: 'assignment_lifecycle', status: 'completed',
      started_at: '2026-10-24 10:00:00', finished_at: '2026-10-24 10:00:05', http_status: 200,
      error_summary: null, details: JSON.stringify({ cancelled: 1, metrics: buildJobMetrics(1, 2) }),
    });
    expect(run.metrics).toEqual(m(3, 1, 2));
  });
});
