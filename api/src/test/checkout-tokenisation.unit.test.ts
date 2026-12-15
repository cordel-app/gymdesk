// #4437 — which hosted checkout opens the payer's MONEI recurring sequence.
import { describe, expect, it } from 'vitest';
import { hasRecurringCredentials, startsRecurringSequence } from '../domain/checkoutTokenisation';

describe('startsRecurringSequence()', () => {
  it('opens one for a Members App payer with no complete credentials', () => {
    expect(startsRecurringSequence({ channel: 'members_app', stored: null })).toBe(true);
    expect(startsRecurringSequence({ channel: 'members_app', stored: { payment_token: 'tok', sequence_id: null } })).toBe(true);
    expect(startsRecurringSequence({ channel: 'members_app', stored: { payment_token: null, sequence_id: 'seq' } })).toBe(true);
  });

  it('opens none when both values are stored', () => {
    expect(startsRecurringSequence({ channel: 'members_app', stored: { payment_token: 'tok', sequence_id: 'seq' } })).toBe(false);
  });

  it('opens none outside the Members App', () => {
    expect(startsRecurringSequence({ channel: 'admin_app', stored: null })).toBe(false);
    expect(startsRecurringSequence({ channel: null, stored: null })).toBe(false);
  });

  it('counts credentials only when both are present', () => {
    expect(hasRecurringCredentials(undefined)).toBe(false);
    expect(hasRecurringCredentials({ payment_token: '', sequence_id: 'seq' })).toBe(false);
    expect(hasRecurringCredentials({ payment_token: 'tok', sequence_id: 'seq' })).toBe(true);
  });
});
