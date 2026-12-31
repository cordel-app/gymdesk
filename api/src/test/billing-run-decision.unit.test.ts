// #3808 stage 9 — the one decision the billing run and its Sandbox ask of a due Billing Event.
import { describe, expect, it } from 'vitest';
import { decideDueEvent, skipMessage, type DecisionAttempt } from '../domain/billingRunDecision';

const due = { status: 'scheduled', event_type: 'charge_created', amount: 25, overdue_at: null, payment_method: 'automated' };
const card = { has_card: true, card_readable: true };

function attempt(over: Partial<DecisionAttempt> = {}): DecisionAttempt {
  return {
    id: 1, method: 'provider', providerStatus: 'FAILED', providerRef: 'r', status: 'failed',
    attempt_day: '2026-12-01', today: false, ...over,
  };
}

describe('decideDueEvent (#3808 stage 9)', () => {
  it('charges a due Automated event whose payer has a stored card', () => {
    expect(decideDueEvent(due, [], card, 2)).toEqual({ kind: 'charge' });
  });

  it('skips an event that is no longer due', () => {
    expect(decideDueEvent(null, [], card, 2)).toMatchObject({ kind: 'skip', reason: 'not_due' });
    expect(decideDueEvent({ ...due, status: 'paid' }, [], card, 2)).toMatchObject({ kind: 'skip', reason: 'not_due' });
  });

  it('refuses through the charge guard when an earlier attempt settled', () => {
    const d = decideDueEvent(due, [attempt({ providerStatus: 'SUCCEEDED', status: 'completed' })], card, 2);
    expect(d).toMatchObject({ kind: 'skip', reason: 'charge_guard', attemptIds: [1] });
  });

  it('marks a non-Automated event Overdue once, then skips', () => {
    const cash = { ...due, payment_method: 'cash' };
    expect(decideDueEvent(cash, [], card, 2)).toEqual({ kind: 'overdue' });
    expect(decideDueEvent({ ...cash, status: 'overdue', overdue_at: '2026-12-01' }, [], card, 2))
      .toMatchObject({ kind: 'skip', reason: 'already_overdue' });
  });

  it('never charges an event with no payment method: Failed once, then skipped; Overdue and zero amounts as they were (#4904)', () => {
    const none = { ...due, payment_method: null };
    expect(decideDueEvent(none, [], card, 2)).toEqual({ kind: 'no_method' });
    expect(decideDueEvent({ ...none, status: 'failed', event_type: 'failed_billing' }, [], card, 2))
      .toMatchObject({ kind: 'skip', reason: 'already_failed_no_method' });
    expect(decideDueEvent({ ...none, status: 'overdue', overdue_at: '2026-12-01' }, [], card, 2))
      .toMatchObject({ kind: 'skip', reason: 'already_overdue' });
    expect(decideDueEvent({ ...none, amount: 0 }, [], card, 2)).toEqual({ kind: 'waive' });
  });

  it('keeps one attempt per day and stops after the failed days', () => {
    expect(decideDueEvent({ ...due, status: 'failed' }, [attempt({ today: true })], card, 2))
      .toMatchObject({ kind: 'skip', reason: 'attempted_today' });
    expect(decideDueEvent({ ...due, status: 'failed' }, [attempt(), attempt({ id: 2, attempt_day: '2026-12-02' })], card, 2))
      .toMatchObject({ kind: 'skip', reason: 'max_failed_days' });
  });

  it('waives a zero amount, even for a payer with no card', () => {
    expect(decideDueEvent({ ...due, amount: 0 }, [], { ...card, has_card: false }, 2)).toEqual({ kind: 'waive' });
  });

  it('marks an Automated payer with no stored card Failed once, then skips', () => {
    const none = { ...card, has_card: false };
    expect(decideDueEvent(due, [], none, 2)).toEqual({ kind: 'no_token' });
    expect(decideDueEvent({ ...due, status: 'failed', event_type: 'failed_billing' }, [], none, 2))
      .toMatchObject({ kind: 'skip', reason: 'already_failed_no_card' });
  });

  it('a stored card that cannot be decrypted is its own error, asked only when it would be charged (#4688)', () => {
    const unreadable = { ...card, card_readable: false };
    expect(decideDueEvent(due, [], unreadable, 2)).toEqual({ kind: 'token_unreadable' });
    expect(decideDueEvent({ ...due, amount: 0 }, [], unreadable, 2)).toEqual({ kind: 'waive' });
    expect(decideDueEvent({ ...due, payment_method: 'cash' }, [], unreadable, 2)).toEqual({ kind: 'overdue' });
  });

  it('words a skip for the report', () => {
    expect(skipMessage({ kind: 'skip', reason: 'attempted_today' })).toBe('Skipped: already attempted today');
  });
});
