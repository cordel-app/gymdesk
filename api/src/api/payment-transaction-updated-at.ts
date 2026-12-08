/**
 * #4123: a Payment Transaction's **Last Updated** (`payment_requests.updated_at`).
 *
 * The column advances by itself on every write that changes the row
 * (`ON UPDATE CURRENT_TIMESTAMP`, migration 554). The one case it cannot see
 * is a successful provider read-back whose answer repeats what is stored: the
 * response was received and processed, so the transaction's data is current
 * as of now, but nothing changed. That is this function, and only that.
 *
 * It is called after a provider answer was processed — never when a lookup is
 * merely sent or fails — by `settleFromProviderLookup()`, which every
 * read-back goes through (the hosted page's confirmation, the cleanup's
 * reconciliation, the Pending Payment cancel and, with #4122, the staff refresh). Its callers
 * have already checked that the answer's order is the request's own.
 */

import { db } from '../infra/db';

export async function touchProcessedProviderResponse(orderId: string | null | undefined): Promise<void> {
  if (!orderId) return;
  await db.query(
    'UPDATE payment_requests SET updated_at = UTC_TIMESTAMP() WHERE provider_order = ?',
    [orderId]);
}
