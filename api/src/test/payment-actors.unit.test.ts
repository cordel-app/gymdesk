import { describe, expect, it } from 'vitest';
import { latestBillingEventActor, paymentTransactionActor } from '../domain/paymentActors';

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
