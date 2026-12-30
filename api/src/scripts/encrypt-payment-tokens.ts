/**
 * #4688, #4860 — encrypt the stored cards that are not on their gym's own key yet.
 *
 *   npm run payment-tokens:encrypt              # dry run (default): prints counts only
 *   npm run payment-tokens:encrypt -- --execute # write
 *
 * On a VPS, from the deployed image: `node dist/scripts/encrypt-payment-tokens.js`. Safe to run
 * again; it never prints a token.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { PAYMENT_TOKENS_KEY_ENV, paymentTokensMasterKey } from '../domain/paymentTokenEncryption';
import { encryptStoredPaymentTokens } from '../api/payment-token-backfill';

async function main() {
  const execute = process.argv.includes('--execute');
  if (!paymentTokensMasterKey()) throw new Error(`${PAYMENT_TOKENS_KEY_ENV} is not set to 32 bytes of base64; nothing was changed.`);
  const r = await encryptStoredPaymentTokens({ execute });
  console.log(`${execute ? 'Encrypted' : 'Dry run, would encrypt'} with their gym's key: ${r.moved} cards of ${r.gyms} gyms.`
    + ` Cannot be decrypted, left as they are: ${r.unreadable}.`);
  await db.end();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await db.end().catch(() => {});
  process.exit(1);
});
