/**
 * #4437 — the I/O half of `domain/checkoutTokenisation.ts`: reads the payer's stored MONEI
 * credentials and the request's channel, and answers whether the hosted checkout about to be
 * created opens the payer's recurring sequence (`CreatePaymentRequestParams.startRecurringSequence`).
 * Every Members App caller of `createPaymentRequest()` asks it with the member whose card the
 * completed payment is stored on (`recordedPayer()` of the request it writes).
 */
import { startsRecurringSequence, type StoredCredentials } from '../domain/checkoutTokenisation';
import { db, Tx } from '../infra/db';
import { currentRequestChannel } from '../infra/requestChannel';

type Q = Pick<Tx, 'query'> | typeof db;

export async function loadStoredCredentials(q: Q, gymId: string, payerMemberId: number): Promise<StoredCredentials | null> {
  const { rows } = await q.query<StoredCredentials>(
    `SELECT payment_token, sequence_id FROM payment_methods
      WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND sequence_id IS NOT NULL
      ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1`,
    [gymId, payerMemberId]);
  return rows[0] ?? null;
}

export async function checkoutStartsRecurringSequence(q: Q, gymId: string, payerMemberId: number): Promise<boolean> {
  const channel = currentRequestChannel();
  if (channel !== 'members_app') return false;
  return startsRecurringSequence({ channel, stored: await loadStoredCredentials(q, gymId, payerMemberId) });
}
