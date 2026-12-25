// #4761 — which Billing Events still await a payment, and the failed payment of 0 that does not.
import { describe, expect, it } from 'vitest';
import { isUnresolvedBillingEvent, isZeroAmountFailure } from '../domain/unresolvedPayment';

describe('isUnresolvedBillingEvent (#4761)', () => {
  it('a failed payment is unresolved only when it has an amount', () => {
    for (const zero of [0, '0', '0.00']) expect(isUnresolvedBillingEvent('failed', zero)).toBe(false);
    for (const owed of [0.01, '20.00']) expect(isUnresolvedBillingEvent('failed', owed)).toBe(true);
    // An unknown amount is not a zero one.
    expect(isZeroAmountFailure('failed', null)).toBe(false);
    expect(isUnresolvedBillingEvent('failed', null)).toBe(true);
  });

  it('every other status keeps its answer whatever the amount', () => {
    for (const amount of ['0.00', '20.00']) {
      for (const s of ['scheduled', 'overdue', 'pending']) expect(isUnresolvedBillingEvent(s, amount)).toBe(true);
      // #3435 stage 2: a cancelled event is resolved.
      for (const s of ['paid', 'waived', 'cancelled', 'expired_24h', 'refunded', null]) {
        expect(isUnresolvedBillingEvent(s, amount)).toBe(false);
      }
    }
  });
});
