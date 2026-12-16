// #4523 — the Billing Cleanup counters' naming and arithmetic.
import { describe, expect, it } from 'vitest';
import {
  BILLING_CLEANUP_ACTION_COUNTERS, BILLING_CLEANUP_ENTITIES, billingCleanupDetails, billingCleanupMetrics,
  emptyBillingCleanupTally,
} from '../domain/billingCleanupMetrics';

const actions = (over: Partial<Record<(typeof BILLING_CLEANUP_ACTION_COUNTERS)[number], number>> = {}) =>
  Object.fromEntries(BILLING_CLEANUP_ACTION_COUNTERS.map((a) => [a, over[a] ?? 0])) as Record<(typeof BILLING_CLEANUP_ACTION_COUNTERS)[number], number>;

describe('billingCleanupMetrics', () => {
  it('adds every entity outcome into the standard metrics, processed their sum', () => {
    const t = emptyBillingCleanupTally();
    t['Payment Requests'].updated = 3;
    t['Payment Requests'].failed = 1;
    t['Payment Requests'].skipped = 2;
    t.Purchases.updated = 1;
    t.Carts.deleted = 1;
    t.Carts.skipped = 1;
    t['Product Set Drafts'].deleted = 1;
    t['Purchase Drafts'].deleted = 2;
    t['Billing Events'].updated = 1;
    expect(billingCleanupMetrics(t)).toEqual({ processed: 13, created: 0, updated: 5, skipped: 3, failed: 1, deleted: 4 });
  });

  it('never adds an action counter to the metrics: a breakdown is not a further item', () => {
    const t = emptyBillingCleanupTally();
    t['Payment Requests'].updated = 2;
    const d = billingCleanupDetails(t, actions({
      'Payment Requests expired': 2, 'Payment Requests expired unopened': 1, 'Payment Requests expired abandoned': 1,
    }));
    expect(d.metrics).toEqual({ processed: 2, created: 0, updated: 2, skipped: 0, failed: 0, deleted: 0 });
  });

  it('names every entity outcome and action counter, and nothing about refunds', () => {
    const d = billingCleanupDetails(emptyBillingCleanupTally(), actions());
    expect(BILLING_CLEANUP_ENTITIES).not.toContain('Refunded Payments');
    expect(Object.keys(d)).toHaveLength(BILLING_CLEANUP_ENTITIES.length * 5 + BILLING_CLEANUP_ACTION_COUNTERS.length + 1);
    expect(d).toHaveProperty('Carts created', 0);
    expect(d).toHaveProperty('Purchase Drafts deleted', 0);
    expect(d).toHaveProperty('Billing Events expired', 0);
    expect(Object.keys(d).some((k) => /refund/i.test(k))).toBe(false);
  });
});
