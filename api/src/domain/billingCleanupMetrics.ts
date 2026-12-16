import { JOB_METRIC_OUTCOMES, buildOutcomeMetrics, type JobMetricOutcome, type JobMetrics } from './jobRuns';

/**
 * #4523 — the Billing Cleanup job's counters: the six standard metrics, the five outcomes per
 * entity it handles, and its action-specific counters, under names that say both the entity and
 * the action. Pure; `api/src/api/billing-cleanup.ts` tallies, this module names and adds up.
 *
 * Every record the job evaluates is one item of exactly one entity, counted in exactly one
 * outcome, so the per-entity outcomes add up to the standard metrics and
 * `processed = created + updated + skipped + failed + deleted` holds. A parent and its children
 * are separate items of separate entities (a Cart and the Product Set Drafts and Purchase Drafts it
 * held), never one item counted twice; a record a step merely reaches through another (the open
 * attempts and purchases a Billing Event's expiry closes) is not an item of its own.
 */

/** The entities the job handles, in the order its steps reach them. */
export const BILLING_CLEANUP_ENTITIES = [
  'Payment Requests',
  'Purchases',
  'Carts',
  'Product Set Drafts',
  'Purchase Drafts',
  'Billing Events',
] as const;
export type BillingCleanupEntity = (typeof BILLING_CLEANUP_ENTITIES)[number];

/**
 * The action-specific counters, each a breakdown of its entity's outcomes rather than a
 * further item: `Payment Requests expired` is the total of its `unopened` and `abandoned` parts,
 * never added to them.
 */
export const BILLING_CLEANUP_ACTION_COUNTERS = [
  'Payment Requests expired',
  'Payment Requests expired unopened',
  'Payment Requests expired abandoned',
  'Payment Requests reconciled',
  'Purchases cancelled',
  'Carts expired',
  'Product Set Drafts expired',
  'Purchase Drafts expired',
  'Billing Events expired',
] as const;
export type BillingCleanupActionCounter = (typeof BILLING_CLEANUP_ACTION_COUNTERS)[number];

/** The key of one entity's outcome counter, e.g. `Carts deleted`. */
export function entityOutcomeKey(entity: BillingCleanupEntity, outcome: JobMetricOutcome): string {
  return `${entity} ${outcome}`;
}

export type BillingCleanupTally = Record<BillingCleanupEntity, Record<JobMetricOutcome, number>>;

export function emptyBillingCleanupTally(): BillingCleanupTally {
  const tally = {} as BillingCleanupTally;
  for (const e of BILLING_CLEANUP_ENTITIES) {
    tally[e] = { created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 };
  }
  return tally;
}

/** The standard metrics: every entity's outcomes added up. */
export function billingCleanupMetrics(tally: BillingCleanupTally): JobMetrics {
  const totals: Record<JobMetricOutcome, number> = { created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 };
  for (const e of BILLING_CLEANUP_ENTITIES) {
    for (const k of JOB_METRIC_OUTCOMES) totals[k] += tally[e][k];
  }
  return buildOutcomeMetrics(totals);
}

/**
 * What the job answers and stores in its run's `details`: the per-entity outcomes, then the
 * action counters, then the standard `metrics` (the Jobs UI reads `metrics`, and lists every other
 * key under its own name).
 */
export function billingCleanupDetails(
  tally: BillingCleanupTally,
  actions: Record<BillingCleanupActionCounter, number>,
): Record<string, number | JobMetrics> {
  const out: Record<string, number | JobMetrics> = {};
  for (const e of BILLING_CLEANUP_ENTITIES) {
    for (const k of JOB_METRIC_OUTCOMES) out[entityOutcomeKey(e, k)] = tally[e][k];
  }
  for (const a of BILLING_CLEANUP_ACTION_COUNTERS) out[a] = actions[a];
  out.metrics = billingCleanupMetrics(tally);
  return out;
}
