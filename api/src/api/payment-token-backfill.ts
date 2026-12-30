/**
 * #4688, #4860 — moves the stored cards that are not encrypted with their gym's own key to it: a
 * plain one, and one whose token is still encrypted directly under the master key. The operator
 * script is `scripts/encrypt-payment-tokens.ts`.
 *
 * One transaction per gym, under the locks of a rotation, so a card stored by a settlement in
 * between is never overwritten with the older one. A second run finds nothing. `updated_at` is not
 * touched: it is when the card on file was stored. Counts only: no credential is reported.
 */
import { db } from '../infra/db';
import { gymsWithCardsToMove, moveCardsToGymKey } from '../infra/gym-payment-token-keys';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { auditPaymentKeyCreated } from './payment-token';

export interface PaymentTokenBackfill {
  gyms: number;
  /** Cards moved to their gym's key, or to be moved in a dry run. */
  moved: number;
  /** Cards that cannot be decrypted. Left as they are. */
  unreadable: number;
}

export async function encryptStoredPaymentTokens(opts: { execute: boolean }): Promise<PaymentTokenBackfill> {
  const out: PaymentTokenBackfill = { gyms: 0, moved: 0, unreadable: 0 };
  for (const gymId of await gymsWithCardsToMove(db)) {
    const done = await db.transaction(async (tx) => {
      const r = await moveCardsToGymKey(tx, gymId, SYSTEM_ACTOR, opts.execute);
      if (r.keyCreated != null) await auditPaymentKeyCreated(tx, gymId, r.keyCreated);
      return r;
    });
    out.gyms += 1;
    out.moved += done.moved;
    out.unreadable += done.unreadable;
  }
  return out;
}
