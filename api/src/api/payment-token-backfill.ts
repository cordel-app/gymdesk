/**
 * #4688 — encrypts the `payment_methods.payment_token` values stored before the key existed.
 * The operator script is `scripts/encrypt-payment-tokens.ts`.
 *
 * Rows are read in id order, a batch per transaction, under a row lock, so a card stored by a
 * settlement in between is never overwritten with the older token. A value already encrypted is
 * counted and left alone, which makes a second run find nothing. `updated_at` is not touched: it
 * is when the card on file was stored. Counts only: no token, plain or encrypted, is reported.
 */
import { db } from '../infra/db';
import { decryptPaymentToken, encryptPaymentToken, isEncryptedPaymentToken } from '../domain/paymentTokenEncryption';

export interface PaymentTokenBackfill {
  /** Rows holding a plain token: encrypted, or to be encrypted in a dry run. */
  plain: number;
  alreadyEncrypted: number;
  /** Of `alreadyEncrypted`, those this key cannot decrypt. Left as they are. */
  unreadable: number;
}

export async function encryptStoredPaymentTokens(
  opts: { key: Buffer; execute: boolean; batchSize?: number },
): Promise<PaymentTokenBackfill> {
  const batch = opts.batchSize ?? 200;
  if (!Number.isInteger(batch) || batch < 1) throw new Error('batchSize must be a positive integer');
  const out: PaymentTokenBackfill = { plain: 0, alreadyEncrypted: 0, unreadable: 0 };
  let lastId = 0;
  for (;;) {
    const read = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: number; gym_id: string; member_id: number; payment_token: string }>(
        `SELECT id, gym_id, member_id, payment_token FROM payment_methods
          WHERE id > ? AND payment_token IS NOT NULL AND payment_token <> ''
          ORDER BY id LIMIT ${batch}${opts.execute ? ' FOR UPDATE' : ''}`, [lastId]);
      for (const r of rows) {
        lastId = Number(r.id);
        const owner = { gymId: r.gym_id, memberId: Number(r.member_id) };
        if (isEncryptedPaymentToken(r.payment_token)) {
          out.alreadyEncrypted += 1;
          if (!decryptPaymentToken(opts.key, owner, r.payment_token).ok) out.unreadable += 1;
          continue;
        }
        out.plain += 1;
        if (opts.execute) {
          await tx.query('UPDATE payment_methods SET payment_token = ? WHERE id = ? AND gym_id = ?',
            [encryptPaymentToken(opts.key, owner, r.payment_token), r.id, r.gym_id]);
        }
      }
      return rows.length;
    });
    if (read < batch) return out;
  }
}
