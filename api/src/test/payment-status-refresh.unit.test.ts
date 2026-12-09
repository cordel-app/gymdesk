import { describe, expect, it } from 'vitest';
import { isRefreshableTransaction, refreshableLatestTransactionId, refreshStatusAction } from '../domain/paymentStatusRefresh';

describe('#4122 which Payment Transaction may be refreshed from the provider', () => {
  const tx = (o: Partial<{ method: string | null; transaction_type: string | null; provider_ref: string | null }>) =>
    ({ method: 'provider', transaction_type: 'payment', provider_ref: 'pay_1', ...o });

  it('offers a provider payment that carries the provider reference', () => {
    expect(isRefreshableTransaction(tx({}))).toBe(true);
    // A pre-#2451 attempt (no method) was always a provider attempt.
    expect(isRefreshableTransaction(tx({ method: null }))).toBe(true);
  });

  it('never offers cash, card-terminal, waived, refund or unreferenced transactions', () => {
    for (const method of ['cash', 'card_terminal', 'waive']) expect(isRefreshableTransaction(tx({ method }))).toBe(false);
    expect(isRefreshableTransaction(tx({ transaction_type: 'refund' }))).toBe(false);
    expect(isRefreshableTransaction(tx({ provider_ref: null }))).toBe(false);
    expect(isRefreshableTransaction(tx({ provider_ref: '  ' }))).toBe(false);
  });

  it('a Billing Event offers only its latest transaction, and only when it is a provider one', () => {
    expect(refreshableLatestTransactionId({ id: 4, ...tx({}) })).toBe(4);
    expect(refreshableLatestTransactionId({ id: 5, ...tx({ method: 'cash' }) })).toBeNull();
    expect(refreshableLatestTransactionId(null)).toBeNull();
  });
});

describe('#4142 how the Billing Event menu offers Refresh payment status', () => {
  const tx = (o: Partial<{ method: string | null; transaction_type: string | null; provider_ref: string | null }>) =>
    ({ method: 'provider', transaction_type: 'payment', provider_ref: 'pay_1', ...o });

  it('enables it for a referenced provider transaction, a pre-#2451 NULL method included', () => {
    expect(refreshStatusAction(tx({}))).toBe('enabled');
    expect(refreshStatusAction(tx({ method: null }))).toBe('enabled');
  });

  it('disables it for a provider transaction with no provider reference', () => {
    expect(refreshStatusAction(tx({ provider_ref: null }))).toBe('disabled');
    expect(refreshStatusAction(tx({ provider_ref: '  ' }))).toBe('disabled');
  });

  it('offers nothing with no transaction, a non-provider one or a refund', () => {
    expect(refreshStatusAction(null)).toBeNull();
    for (const method of ['cash', 'card_terminal', 'waive']) expect(refreshStatusAction(tx({ method }))).toBeNull();
    expect(refreshStatusAction(tx({ transaction_type: 'refund' }))).toBeNull();
  });
});
