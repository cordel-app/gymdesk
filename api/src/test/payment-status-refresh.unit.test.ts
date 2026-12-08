import { describe, expect, it } from 'vitest';
import { isRefreshableTransaction, refreshableLatestTransactionId } from '../domain/paymentStatusRefresh';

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
