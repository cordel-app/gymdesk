// #3808 stage 9 — the one decision the billing run and its Sandbox ask of a due Billing Event.
import { describe, expect, it } from 'vitest';
import { decideDueEvent, skipMessage, type DecisionAttempt } from '../domain/billingRunDecision';
import { retryProgress } from '../domain/billingRetryPolicy';

const due = { status: 'scheduled', event_type: 'charge_created', amount: 25, overdue_at: null, payment_method: 'automated' };
const card = { has_card: true, card_readable: true };

function attempt(over: Partial<DecisionAttempt> = {}): DecisionAttempt {
  return {
    id: 1, method: 'provider', providerStatus: 'FAILED', providerRef: 'r', status: 'failed',
    source: 'billing_run', days_ago: 1, ...over,
  };
}

describe('decideDueEvent (#3808 stage 9)', () => {
  it('charges a due Automated event whose payer has a stored card', () => {
    expect(decideDueEvent(due, [], card)).toEqual({ kind: 'charge', retry: 0 });
  });

  it('skips an event that is no longer due', () => {
    expect(decideDueEvent(null, [], card)).toMatchObject({ kind: 'skip', reason: 'not_due' });
    expect(decideDueEvent({ ...due, status: 'paid' }, [], card)).toMatchObject({ kind: 'skip', reason: 'not_due' });
  });

  it('refuses through the charge guard when an earlier attempt settled', () => {
    const d = decideDueEvent(due, [attempt({ providerStatus: 'SUCCEEDED', status: 'completed' })], card);
    expect(d).toMatchObject({ kind: 'skip', reason: 'charge_guard', attemptIds: [1] });
  });

  it('marks a non-Automated event Overdue once, then skips', () => {
    const cash = { ...due, payment_method: 'cash' };
    expect(decideDueEvent(cash, [], card)).toEqual({ kind: 'overdue' });
    expect(decideDueEvent({ ...cash, status: 'overdue', overdue_at: '2026-12-01' }, [], card))
      .toMatchObject({ kind: 'skip', reason: 'already_overdue' });
  });

  it('never charges an event with no payment method: Failed once, then skipped; Overdue and zero amounts as they were (#4904)', () => {
    const none = { ...due, payment_method: null };
    expect(decideDueEvent(none, [], card)).toEqual({ kind: 'no_method' });
    expect(decideDueEvent({ ...none, status: 'failed', event_type: 'failed_billing' }, [], card))
      .toMatchObject({ kind: 'skip', reason: 'already_failed_no_method' });
    expect(decideDueEvent({ ...none, status: 'overdue', overdue_at: '2026-12-01' }, [], card))
      .toMatchObject({ kind: 'skip', reason: 'already_overdue' });
    expect(decideDueEvent({ ...none, amount: 0 }, [], card)).toEqual({ kind: 'waive' });
  });

  describe('the retry schedule (#4906)', () => {
    const failed = { ...due, status: 'failed', event_type: 'failed_billing' };
    /** `n` attempts of the run, the last one `daysAgo` days ago. */
    const ran = (n: number, daysAgo: number) => Array.from({ length: n }, (_, i) =>
      attempt({ id: i + 1, days_ago: daysAgo + (n - 1 - i) }));

    // Retry number, days that must have passed since the attempt before it.
    it.each([[1, 0], [2, 1], [3, 1], [4, 1], [5, 4], [6, 7]])('retry %i is made %i day(s) after the attempt before it', (retry, days) => {
      expect(decideDueEvent(failed, ran(retry, days), card)).toEqual({ kind: 'charge', retry });
      // A run that was missed makes it late, never twice.
      expect(decideDueEvent(failed, ran(retry, days + 3), card)).toEqual({ kind: 'charge', retry });
      if (days > 0) {
        expect(decideDueEvent(failed, ran(retry, days - 1), card)).toMatchObject({ kind: 'skip', reason: 'retry_not_due' });
      }
    });

    it('never makes a seventh retry, however long ago the sixth was', () => {
      expect(decideDueEvent(failed, ran(7, 400), card)).toMatchObject({ kind: 'skip', reason: 'retries_exhausted' });
    });

    it('a staff Retry or a payment link uses up no retry, and keeps the run off the event that day only', () => {
      const staff = (days_ago: number) => attempt({ id: 9, source: 'retry', days_ago });
      expect(decideDueEvent(failed, [...ran(2, 1), staff(0)], card)).toMatchObject({ kind: 'skip', reason: 'attempted_today' });
      expect(decideDueEvent(failed, [...ran(2, 2), staff(1)], card)).toEqual({ kind: 'charge', retry: 2 });
      expect(decideDueEvent(due, [staff(1), staff(2), staff(3)], card)).toEqual({ kind: 'charge', retry: 0 });
    });

    it.each([
      ['pending', { status: 'pending', providerStatus: 'PENDING_PROCESSING' }],
      ['of unknown outcome', { status: 'pending', providerStatus: null, providerRef: null }],
    ])('never retries while an attempt is %s', (_n, over) => {
      expect(decideDueEvent(failed, [attempt({ days_ago: 30, ...over })], card)).toMatchObject({ kind: 'skip', reason: 'charge_guard' });
    });

    it('leaves alone an event the previous rule had already given up on', () => {
      expect(decideDueEvent({ ...failed, auto_retry_stopped_at: '2026-12-31' }, ran(2, 30), card))
        .toMatchObject({ kind: 'skip', reason: 'retries_exhausted' });
    });
  });

  it('counts and labels only the automatic retries, never the initial attempt (#4906)', () => {
    expect([0, 1, 2, 7].map((n) => retryProgress('failed_billing', n).retry_count)).toEqual([0, 0, 1, 6]);
    expect(retryProgress('charge_created', 0)).toEqual({ retry_count: 0, max_retries: 6 });
    expect(retryProgress('product_purchase', 0)).toEqual({ retry_count: 0, max_retries: null });
  });

  it('waives a zero amount, even for a payer with no card', () => {
    expect(decideDueEvent({ ...due, amount: 0 }, [], { ...card, has_card: false })).toEqual({ kind: 'waive' });
  });

  it('marks an Automated payer with no stored card Failed once, then skips', () => {
    const none = { ...card, has_card: false };
    expect(decideDueEvent(due, [], none)).toEqual({ kind: 'no_token' });
    expect(decideDueEvent({ ...due, status: 'failed', event_type: 'failed_billing' }, [], none))
      .toMatchObject({ kind: 'skip', reason: 'already_failed_no_card' });
  });

  it('a stored card that cannot be decrypted is its own error, asked only when it would be charged (#4688)', () => {
    const unreadable = { ...card, card_readable: false };
    expect(decideDueEvent(due, [], unreadable)).toEqual({ kind: 'token_unreadable' });
    expect(decideDueEvent({ ...due, amount: 0 }, [], unreadable)).toEqual({ kind: 'waive' });
    expect(decideDueEvent({ ...due, payment_method: 'cash' }, [], unreadable)).toEqual({ kind: 'overdue' });
  });

  it('words a skip for the report', () => {
    expect(skipMessage({ kind: 'skip', reason: 'attempted_today' })).toBe('Skipped: already attempted today');
  });
});
