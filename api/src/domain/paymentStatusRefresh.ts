/**
 * #4122: which Payment Transaction a staff member may ask the payment provider
 * about again (*Refresh payment status*) — pure, no DB.
 *
 * Only a payment the provider holds can be looked up: an attempt of method
 * `provider` (a NULL method is a pre-#2451 row, which was always a provider
 * attempt — the reading the charge guard gives it too) that carries the
 * provider's payment reference. Cash, card-terminal and waived attempts were
 * never sent to a provider, and a refund row is the refund of a payment, not a
 * payment the lookup reads back, so none of them offers the action. A provider
 * attempt with no reference yet (a checkout nobody opened) has nothing to look up.
 */

export interface RefreshableTransactionLike {
  method: string | null;
  transaction_type: string | null;
  provider_ref: string | null;
}

export function isRefreshableTransaction(tx: RefreshableTransactionLike): boolean {
  if (tx.transaction_type === 'refund') return false;
  if ((tx.method ?? 'provider') !== 'provider') return false;
  return typeof tx.provider_ref === 'string' && tx.provider_ref.trim() !== '';
}

/**
 * A Billing Event offers the action for its **latest** Payment Transaction only,
 * and only when that one is a provider transaction: an older provider attempt
 * behind a later cash one is not what the event's status is about. `latest` is
 * the event's newest attempt (refunds are never an event's attempt), `null`
 * with none.
 */
export function refreshableLatestTransactionId(
  latest: (RefreshableTransactionLike & { id: number }) | null,
): number | null {
  return latest && isRefreshableTransaction(latest) ? Number(latest.id) : null;
}

/**
 * #4142: how a Billing Event's `⋮` menu offers *Refresh payment status*, from
 * its **latest** Payment Transaction: `enabled` when that one is refreshable,
 * `disabled` when it is a provider attempt with no provider reference yet (the
 * provider refused the request before creating a payment, or nobody opened the
 * checkout — there is nothing to look up), `null` (no item) with no transaction
 * or a latest one that was never a provider payment (cash, card terminal, waive).
 */
export type RefreshStatusAction = 'enabled' | 'disabled';

export function refreshStatusAction(latest: RefreshableTransactionLike | null): RefreshStatusAction | null {
  if (!latest) return null;
  if (latest.transaction_type === 'refund') return null;
  if ((latest.method ?? 'provider') !== 'provider') return null;
  return isRefreshableTransaction(latest) ? 'enabled' : 'disabled';
}
