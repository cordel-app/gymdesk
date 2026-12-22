// #4688 — the stored form of `payment_methods.payment_token`.
//
// Encrypted: `v1:` + base64(IV | auth tag | ciphertext), AES-256-GCM through `sealBytes()`
// under `PAYMENT_TOKENS_ENCRYPTION_KEY`, with the row's gym and member as additional
// authenticated data, so a value copied onto another member's row does not decrypt.
// Plain: anything without a `v<n>:` prefix — a row written before the key existed.
//
// Pure: it never logs and is handed its key. The API reads and writes the column through
// `api/payment-token.ts`; the operator script through `api/payment-token-backfill.ts`.
import { openBytes, parseEncryptionKey, sealBytes } from './credentialEncryption';

export const PAYMENT_TOKENS_KEY_ENV = 'PAYMENT_TOKENS_ENCRYPTION_KEY';
const V1 = 'v1:';
const ANY_VERSION = /^v\d+:/;

/** The row a token belongs to. */
export interface TokenOwner {
  gymId: string;
  memberId: number;
}

export type UnreadableReason = 'no_key' | 'unknown_version' | 'decrypt_failed';

export type TokenReading =
  | { ok: true; token: string }
  | { ok: false; reason: UnreadableReason };

export function paymentTokensKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  return parseEncryptionKey(env[PAYMENT_TOKENS_KEY_ENV]);
}

/** Whether a stored value claims to be encrypted (whatever its version). */
export function isEncryptedPaymentToken(stored: string): boolean {
  return ANY_VERSION.test(stored);
}

function ownerData(o: TokenOwner): Buffer {
  return Buffer.from(`payment_methods.payment_token\n${o.gymId}\n${Number(o.memberId)}`, 'utf8');
}

export function encryptPaymentToken(key: Buffer, owner: TokenOwner, token: string): string {
  return V1 + sealBytes(key, ownerData(owner), Buffer.from(token, 'utf8')).toString('base64');
}

/** The token MONEI issued. A plain value is returned as it is, with or without a key. */
export function decryptPaymentToken(key: Buffer | null, owner: TokenOwner, stored: string): TokenReading {
  if (!isEncryptedPaymentToken(stored)) return { ok: true, token: stored };
  if (!stored.startsWith(V1)) return { ok: false, reason: 'unknown_version' };
  if (!key) return { ok: false, reason: 'no_key' };
  try {
    const plain = openBytes(key, ownerData(owner), Buffer.from(stored.slice(V1.length), 'base64'));
    return { ok: true, token: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'decrypt_failed' };
  }
}
