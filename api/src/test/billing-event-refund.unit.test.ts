// #2480: the pure refund rules (`domain/billingEventRefund.ts`) and the
// cancelled status (`domain/billingEventStatus.ts`).
import { describe, expect, it } from 'vitest';
import {
  decideRefund, isManualRefundMethod, refundBalance, refundMethodFor, refundOutcomeFromProvider, refundState,
} from '../domain/billingEventRefund';
import { canCancelBillingEvent, deriveBillingEventStatus, isAwaitingAction, isPaymentCollected, paymentActionsFor } from '../domain/billingEventStatus';

const lines = [{ id: 1, amount: '30.00', refundedCents: 0 }, { id: 2, amount: '10.00', refundedCents: 1000 }];

describe('refund balance', () => {
  it('reserves pending refunds and ignores failed ones', () => {
    const b = refundBalance(4000, [
      { amount: '10.00', status: 'completed' }, { amount: '5.00', status: 'pending' }, { amount: '20.00', status: 'failed' },
    ]);
    expect(b).toEqual({ collectedCents: 4000, refundedCents: 1500, refundableCents: 2500 });
  });

  it('names the refund state from completed refunds only', () => {
    expect(refundState(4000, 0)).toBe('none');
    expect(refundState(4000, 1000)).toBe('partial');
    expect(refundState(4000, 4000)).toBe('full');
  });
});

describe('decideRefund', () => {
  const balance = refundBalance(4000, [{ amount: '10.00', status: 'completed' }]);
  const all = 'cash' as const; // the original payment's method

  it('full refunds what remains', () => {
    expect(decideRefund({ kind: 'full', method: 'cash' }, balance, lines, all)).toMatchObject({ ok: true, refund: { amountCents: 3000 } });
  });

  it('refuses an unknown kind', () => {
    expect(decideRefund({ kind: 'x', method: 'cash' }, balance, lines, all).ok).toBe(false);
  });

  // #2797: the method is the original payment's, never a choice.
  it('uses the original payment method when the request names none', () => {
    expect(decideRefund({ kind: 'full' }, balance, lines, 'provider')).toMatchObject({ ok: true, refund: { method: 'provider' } });
    expect(decideRefund({ kind: 'full', method: '' }, balance, lines, 'card_terminal')).toMatchObject({ ok: true, refund: { method: 'card_terminal' } });
  });

  it('refuses a request that names a method other than the original one', () => {
    expect(decideRefund({ kind: 'full', method: 'cash' }, balance, lines, 'provider').ok).toBe(false);
    expect(decideRefund({ kind: 'full', method: 'provider' }, balance, lines, 'cash').ok).toBe(false);
    expect(decideRefund({ kind: 'full', method: 'card_terminal' }, balance, lines, 'cash').ok).toBe(false);
    expect(decideRefund({ kind: 'full', method: 'bizum' }, balance, lines, 'cash').ok).toBe(false);
  });

  it('validates an ad-hoc amount', () => {
    for (const amount of [0, '0.00', '-1', '1.001', '', 'x', '30.01', '41']) {
      expect(decideRefund({ kind: 'adhoc', method: 'cash', amount }, balance, lines, all).ok).toBe(false);
    }
    expect(decideRefund({ kind: 'adhoc', method: 'cash', amount: 29.99 }, balance, lines, all))
      .toMatchObject({ ok: true, refund: { amountCents: 2999 } });
  });

  it('selects lines by what each has left, never twice', () => {
    expect(decideRefund({ kind: 'lines', method: 'cash', line_ids: [1] }, balance, lines, all))
      .toMatchObject({ ok: true, refund: { amountCents: 3000, lines: [{ id: 1, cents: 3000 }] } });
    expect(decideRefund({ kind: 'lines', method: 'cash', line_ids: [2] }, balance, lines, all).ok).toBe(false);
    expect(decideRefund({ kind: 'lines', method: 'cash', line_ids: [9] }, balance, lines, all).ok).toBe(false);
    expect(decideRefund({ kind: 'lines', method: 'cash', line_ids: [1] }, refundBalance(4000, [{ amount: '15', status: 'pending' }]), lines, all).ok).toBe(false);
  });

  it('refuses everything once nothing is refundable', () => {
    expect(decideRefund({ kind: 'full', method: 'cash' }, refundBalance(4000, [{ amount: '40', status: 'completed' }]), lines, all).ok).toBe(false);
  });
});

describe('refund methods and provider outcome', () => {
  it('refunds through the original payment method, and through none when it cannot be determined', () => {
    expect(refundMethodFor({ method: 'provider', providerRef: 'p' })).toBe('provider');
    expect(refundMethodFor({ method: 'cash', providerRef: null })).toBe('cash');
    expect(refundMethodFor({ method: 'card_terminal', providerRef: null })).toBe('card_terminal');
    // A provider payment with no reference has no transaction to refund, and is not handed back in cash instead.
    expect(refundMethodFor({ method: 'provider', providerRef: null })).toBeNull();
    expect(refundMethodFor({ method: 'waive', providerRef: null })).toBeNull();
    expect(isManualRefundMethod('cash')).toBe(true);
    expect(isManualRefundMethod('card_terminal')).toBe(true);
    expect(isManualRefundMethod('provider')).toBe(false);
  });

  it('counts only REFUNDED / PARTIALLY_REFUNDED as completed', () => {
    expect(refundOutcomeFromProvider('REFUNDED')).toBe('completed');
    expect(refundOutcomeFromProvider('PARTIALLY_REFUNDED')).toBe('completed');
    expect(refundOutcomeFromProvider('PENDING')).toBe('pending');
    expect(refundOutcomeFromProvider('SUCCEEDED')).toBe('failed');
    expect(refundOutcomeFromProvider(null)).toBe('failed');
  });
});

describe('cancelled status', () => {
  it('reads cancelled even when money arrived, and is never awaiting action', () => {
    expect(deriveBillingEventStatus('payment_recorded', 'expired', true)).toBe('cancelled');
    // #2533 stage 2: cancellation outranks a payment that completed afterwards.
    expect(deriveBillingEventStatus('payment_recorded', 'completed', true)).toBe('cancelled');
    expect(isPaymentCollected('payment_recorded', 'completed')).toBe(true);
    expect(paymentActionsFor({ status: 'cancelled', eventType: 'payment_recorded', scheduledAndDue: true, linked: true, membershipStatus: null, hasMembership: false, amount: 10 }).retry).toBe(false);
    expect(isAwaitingAction('failed_billing', 'expired', true)).toBe(false);
    // #4099: every non-final status is cancellable, no final one is.
    // #4188: every status not already closed, paid and waived included.
    for (const s of ['pending', 'scheduled', 'failed', 'overdue', 'paid', 'waived'] as const) expect(canCancelBillingEvent(s)).toBe(true);
    for (const s of ['cancelled', 'expired_24h', null] as const) {
      expect(canCancelBillingEvent(s)).toBe(false);
    }
  });
});
