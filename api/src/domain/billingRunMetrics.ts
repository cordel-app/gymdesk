import { buildOutcomeMetrics, type JobMetrics } from './jobRuns';

/**
 * #4522: the Billing Run's standard job metrics, with the Billing Event as the unit.
 *
 * The candidate set is the day's selection (`billingRunSelectionSql()`: the `scheduled` events
 * due today or earlier, the `failed` ones due for a retry and the `overdue` ones), never every
 * event in those statuses. Each candidate has exactly one outcome:
 *
 * - `updated`: its persisted state changed for the better or for the record — paid
 *   (`succeeded`), `waived`, or marked Overdue (`overdue`); in a Sandbox, also a charge the
 *   real run would take (`would_charge`), the simulated counterpart of `succeeded`;
 * - `failed`: its processing failed — a provider rejection, an unknown outcome, or an
 *   Automated payer with no stored card (the billing `failed` counter, unchanged);
 * - `skipped`: left as it was (refused by the charge guard, already attempted today, …).
 *
 * The run never creates nor deletes a Billing Event, so `created` and `deleted` are always 0.
 * `processed` is their sum, which is the number of candidates the run selected. The
 * billing-specific counters (`succeeded`, `waived`, `paused`, `receipts_issued`, …) stay
 * beside these as details; `paused` and `receipts_issued` count assignments and receipts,
 * not candidates, and are not outcomes.
 */
export interface BillingRunOutcomeCounts {
  succeeded: number;
  waived: number;
  overdue: number;
  failed: number;
  skipped: number;
  /** Sandbox only: candidates the real run would charge. */
  would_charge?: number;
}

export function billingRunMetrics(c: BillingRunOutcomeCounts): JobMetrics {
  return buildOutcomeMetrics({
    created: 0,
    updated: c.succeeded + c.waived + c.overdue + (c.would_charge ?? 0),
    skipped: c.skipped,
    failed: c.failed,
    deleted: 0,
  });
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/**
 * The metrics of one `billing_run_log` row, from the counters it stores. `null` when the row
 * stored nothing to count from, or counters that do not reconcile — never an estimate.
 *
 * - since migration 576 (#4522): the row stores the outcomes themselves, which must sum to
 *   `processed`;
 * - since migration 501 (#3597): the row stores `skipped` and `failed`, so the rest of the
 *   candidates are the status transitions that succeeded (paid, waived, Overdue);
 * - before it: `succeeded + waived` are the updated ones, `failed` the failed ones, the rest
 *   skipped.
 */
export function billingRunLogMetrics(details: Record<string, unknown>): JobMetrics | null {
  const processed = count(details.processed);
  const failed = count(details.failed);
  if (processed === null || failed === null) return null;
  const updated = count(details.updated);
  const skipped = count(details.skipped);
  let metrics: JobMetrics;
  if (updated !== null && skipped !== null) {
    metrics = buildOutcomeMetrics({
      created: count(details.created) ?? 0, updated, skipped, failed, deleted: count(details.deleted) ?? 0,
    });
  } else if (skipped !== null) {
    const rest = processed - skipped - failed;
    if (rest < 0) return null;
    metrics = buildOutcomeMetrics({ updated: rest, skipped, failed });
  } else {
    const succeeded = count(details.succeeded);
    const waived = count(details.waived);
    if (succeeded === null || waived === null) return null;
    const rest = processed - succeeded - waived - failed;
    if (rest < 0) return null;
    metrics = buildOutcomeMetrics({ updated: succeeded + waived, skipped: rest, failed });
  }
  return metrics.processed === processed ? metrics : null;
}
