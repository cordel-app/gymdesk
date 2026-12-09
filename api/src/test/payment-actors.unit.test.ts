import { describe, expect, it } from 'vitest';
import { displayActorName, latestBillingEventActor, paymentTransactionActor, transactionInitiator } from '../domain/paymentActors';

// #3605: who a Billing Event's latest action and a Payment Transaction are attributed to.
describe('paymentTransactionActor', () => {
  it('a transaction raised by the nightly run is the job, whatever it names', () => {
    expect(paymentTransactionActor({ source: 'billing_run', created_by: null })).toEqual({ actor: null, actor_is_job: true });
    expect(paymentTransactionActor({ source: 'billing_run', created_by: 'Pedro' })).toEqual({ actor: null, actor_is_job: true });
  });
  it('a transaction recorded as System is the job', () => {
    expect(paymentTransactionActor({ source: 'manual', created_by: 'System' })).toEqual({ actor: null, actor_is_job: true });
  });
  it('a manual transaction is the staff member who recorded it', () => {
    expect(paymentTransactionActor({ source: 'manual', created_by: 'Pedro' })).toEqual({ actor: 'Pedro', actor_is_job: false });
  });
  it('nobody stored reads null, never an invented actor', () => {
    expect(paymentTransactionActor({ source: 'admin', created_by: null })).toEqual({ actor: null, actor_is_job: false });
    expect(paymentTransactionActor({ source: 'admin', created_by: '  ' })).toEqual({ actor: null, actor_is_job: false });
  });
});

describe('latestBillingEventActor', () => {
  it('takes the newest action', () => {
    expect(latestBillingEventActor([
      { at: '2026-11-01T10:00:00Z', by: 'Ana' },
      { at: '2026-11-03T10:00:00Z', by: 'Pedro' },
      { at: '2026-11-02T10:00:00Z', by: 'System' },
    ])).toEqual({ actor: 'Pedro', actor_is_job: false });
  });
  it('an audit row from a job, or a System snapshot, reads as the job', () => {
    expect(latestBillingEventActor([{ at: '2026-11-03T10:00:00Z', by: 'System', system: true }]))
      .toEqual({ actor: null, actor_is_job: true });
    expect(latestBillingEventActor([{ at: '2026-11-03T10:00:00Z', by: 'System' }]))
      .toEqual({ actor: null, actor_is_job: true });
  });
  it('on a tie the earlier-listed record wins', () => {
    expect(latestBillingEventActor([
      { at: '2026-11-03T10:00:00Z', by: 'Oscar' },
      { at: '2026-11-03T10:00:00Z', by: 'Pedro' },
    ])).toEqual({ actor: 'Oscar', actor_is_job: false });
  });
  it('no dated action reads as nobody', () => {
    expect(latestBillingEventActor([{ at: null, by: 'Pedro' }])).toEqual({ actor: null, actor_is_job: false });
  });
});

// #4193: a job processing a person's payment keeps the person; impersonation names both.
describe('displayActorName', () => {
  it('names the effective member first and the impersonating staff member after', () => {
    expect(displayActorName('Oscar Segarra (impersonating Xavier Egea Vila)'))
      .toBe('Xavier Egea Vila (Impersonated by Oscar Segarra)');
  });
  it('leaves any other text as stored', () => {
    expect(displayActorName('Pedro')).toBe('Pedro');
    expect(displayActorName('Oscar (impersonating)')).toBe('Oscar (impersonating)');
    expect(displayActorName('  ')).toBeNull();
    expect(displayActorName(null)).toBeNull();
  });
  it('applies to a Payment Transaction recorded while impersonating', () => {
    expect(paymentTransactionActor({ source: 'customer', created_by: 'Oscar (impersonating Xavier)' }))
      .toEqual({ actor: 'Xavier (Impersonated by Oscar)', actor_is_job: false });
  });
});

describe('transactionInitiator', () => {
  it('is the person who recorded the transaction', () => {
    expect(transactionInitiator({ source: 'customer', created_by: 'Xavier' })).toBe('Xavier');
    expect(transactionInitiator({ source: 'customer', created_by: 'Oscar (impersonating Xavier)' }))
      .toBe('Oscar (impersonating Xavier)');
  });
  it('is nobody for a job-raised or unnamed transaction', () => {
    expect(transactionInitiator({ source: 'billing_run', created_by: 'System' })).toBeNull();
    expect(transactionInitiator({ source: 'manual', created_by: 'System' })).toBeNull();
    expect(transactionInitiator({ source: 'customer', created_by: null })).toBeNull();
    expect(transactionInitiator(null)).toBeNull();
  });
});

describe('latestBillingEventActor — a job processing a person\'s payment (#4193)', () => {
  it('a webhook outcome on a member-initiated attempt reads as the member', () => {
    expect(latestBillingEventActor([
      { at: '2026-11-03T10:05:00Z', by: 'System', system: true, initiatedBy: 'Xavier' },
      { at: '2026-11-03T10:00:00Z', by: 'Xavier' },
    ])).toEqual({ actor: 'Xavier', actor_is_job: false });
  });
  it('keeps both identities when the attempt was made while impersonating', () => {
    expect(latestBillingEventActor([
      { at: '2026-11-03T10:05:00Z', by: 'System', system: true, initiatedBy: 'Oscar (impersonating Xavier)' },
    ])).toEqual({ actor: 'Xavier (Impersonated by Oscar)', actor_is_job: false });
  });
  it('a job action with no person behind it stays the job', () => {
    expect(latestBillingEventActor([{ at: '2026-11-03T10:05:00Z', by: 'System', system: true, initiatedBy: null }]))
      .toEqual({ actor: null, actor_is_job: true });
  });
  it('a person\'s own action is theirs, whoever started the transaction', () => {
    expect(latestBillingEventActor([{ at: '2026-11-03T10:05:00Z', by: 'Pedro', initiatedBy: 'Xavier' }]))
      .toEqual({ actor: 'Pedro', actor_is_job: false });
  });
});
