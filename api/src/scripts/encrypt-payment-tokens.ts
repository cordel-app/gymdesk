/**
 * #4688 — encrypt the payment tokens stored before `PAYMENT_TOKENS_ENCRYPTION_KEY` existed.
 *
 *   npm run payment-tokens:encrypt              # dry run (default): prints counts only
 *   npm run payment-tokens:encrypt -- --execute # write
 *
 * On a VPS, from the deployed image: `node dist/scripts/encrypt-payment-tokens.js`. Safe to run
 * again; it never prints a token.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { PAYMENT_TOKENS_KEY_ENV, paymentTokensKey } from '../domain/paymentTokenEncryption';
import { encryptStoredPaymentTokens } from '../api/payment-token-backfill';

async function main() {
  const execute = process.argv.includes('--execute');
  const key = paymentTokensKey();
  if (!key) throw new Error(`${PAYMENT_TOKENS_KEY_ENV} is not set to 32 bytes of base64; nothing was changed.`);
  const r = await encryptStoredPaymentTokens({ key, execute });
  console.log(`${execute ? 'Encrypted' : 'Dry run, would encrypt'}: ${r.plain}. Already encrypted: ${r.alreadyEncrypted}`
    + ` (${r.unreadable} of them cannot be decrypted with this key).`);
  await db.end();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await db.end().catch(() => {});
  process.exit(1);
});
