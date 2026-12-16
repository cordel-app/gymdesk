// #4522: the Billing Run's standard outcomes per candidate Billing Event.
import { describe, expect, it } from 'vitest';
import { billingRunMetrics } from '../domain/billingRunMetrics';

describe('billingRunMetrics (#4522)', () => {
  it('puts each candidate in exactly one outcome; created and deleted are always 0', () => {
    const m = billingRunMetrics({ succeeded: 4, waived: 1, overdue: 2, failed: 3, skipped: 5 });
    expect(m).toEqual({ processed: 15, created: 0, updated: 7, skipped: 5, failed: 3, deleted: 0 });
    expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
  });
  it('counts a Sandbox\'s would-be charges as updated, as the real run would', () => {
    expect(billingRunMetrics({ succeeded: 0, waived: 1, overdue: 0, failed: 1, skipped: 0, would_charge: 3 }))
      .toEqual({ processed: 5, created: 0, updated: 4, skipped: 0, failed: 1, deleted: 0 });
  });
  it('an empty day is all zeros', () => {
    expect(billingRunMetrics({ succeeded: 0, waived: 0, overdue: 0, failed: 0, skipped: 0 }))
      .toEqual({ processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 });
  });
});
