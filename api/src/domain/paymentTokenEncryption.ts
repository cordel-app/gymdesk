// #4688, #4860 — the stored form of a card's MONEI credentials (`payment_methods.payment_token`
// and `sequence_id`) and of the key that encrypts them.
//
// Two levels, both AES-256-GCM through `sealBytes()`: each gym has a random key of its own, which
// encrypts its cards' credentials, and that key is stored encrypted ("wrapped") under
// `PAYMENT_TOKENS_ENCRYPTION_KEY`. The additional authenticated data ties a wrapped key to its gym
// and version, and a credential to its column, gym and member, so a value copied onto another
// row or column does not decrypt.
//
// Forms of a credential, by prefix:
//   `v2:`  encrypted with the gym's key. The only form written.
//   `v1:`  a token encrypted directly under the master key (#4688), read until its card is moved.
//   none   plain, stored before there was a key. Read until its card is moved.
//
// Pure: it never logs, and its errors never carry a key or a credential. The keys and the cards
// are read and written by `infra/gym-payment-token-keys.ts`.
import { randomBytes } from 'node:crypto';
import { openBytes, parseEncryptionKey, sealBytes } from './credentialEncryption';

export const PAYMENT_TOKENS_KEY_ENV = 'PAYMENT_TOKENS_ENCRYPTION_KEY';
const V1 = 'v1:';
const V2 = 'v2:';
const ANY_VERSION = /^v\d+:/;

/** The member whose card it is. */
export interface TokenOwner {
  gymId: string;
  memberId: number;
}

export interface CardCredentials {
  paymentToken: string;
  sequenceId: string;
}

export type UnreadableReason = 'no_key' | 'unknown_version' | 'decrypt_failed';

export type TokenReading =
  | ({ ok: true } & CardCredentials)
  | { ok: false; reason: UnreadableReason };

export function paymentTokensMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  return parseEncryptionKey(env[PAYMENT_TOKENS_KEY_ENV]);
}

// A gym id is compared without case by MySQL, so a header in another case is the same gym.
const bound = (...parts: (string | number)[]) => Buffer.from(parts.join('\n').toLowerCase(), 'utf8');

const seal = (version: string, key: Buffer, data: Buffer, plain: Buffer) => version + sealBytes(key, data, plain).toString('base64');
const open = (version: string, key: Buffer, data: Buffer, stored: string) =>
  openBytes(key, data, Buffer.from(stored.slice(version.length), 'base64'));

// ─── The gym's key ───────────────────────────────────────────────────────────

export const newPaymentKey = (): Buffer => randomBytes(32);

const keyData = (gymId: string, version: number) => bound('gym_payment_token_keys', gymId, version);

export function wrapPaymentKey(master: Buffer, gymId: string, version: number, gymKey: Buffer): string {
  return seal(V1, master, keyData(gymId, version), gymKey);
}

/** Throws when the value was altered, belongs to another gym or version, or the master key is not the one it was wrapped with. */
export function unwrapPaymentKey(master: Buffer, gymId: string, version: number, wrapped: string): Buffer {
  if (!wrapped.startsWith(V1)) throw new Error('Unknown version of a wrapped key');
  return open(V1, master, keyData(gymId, version), wrapped);
}

// ─── A card's credentials ────────────────────────────────────────────────────

export type CredentialColumn = 'payment_token' | 'sequence_id';

const credentialData = (column: CredentialColumn, o: TokenOwner) => bound(`payment_methods.${column}`, o.gymId, Number(o.memberId));

/** Whether a stored value is encrypted with a gym's key. */
export const isGymKeyForm = (stored: string): boolean => stored.startsWith(V2);

export function encryptCredential(gymKey: Buffer, column: CredentialColumn, owner: TokenOwner, value: string): string {
  return seal(V2, gymKey, credentialData(column, owner), Buffer.from(value, 'utf8'));
}

export type CredentialReading = { ok: true; value: string } | { ok: false; reason: UnreadableReason };

/** What MONEI issued. `gymKey` opens a `v2:` value and `master` a `v1:` one; a plain value needs neither. */
export function decryptCredential(
  keys: { gymKey: Buffer | null; master: Buffer | null }, column: CredentialColumn, owner: TokenOwner, stored: string,
): CredentialReading {
  if (!ANY_VERSION.test(stored)) return { ok: true, value: stored };
  const v1 = column === 'payment_token' && stored.startsWith(V1);
  if (!v1 && !stored.startsWith(V2)) return { ok: false, reason: 'unknown_version' };
  const key = v1 ? keys.master : keys.gymKey;
  if (!key) return { ok: false, reason: 'no_key' };
  // #4688 bound its tokens to the gym id as it was written, not in lower case.
  const data = v1 ? Buffer.from(`payment_methods.payment_token\n${owner.gymId}\n${Number(owner.memberId)}`, 'utf8') : credentialData(column, owner);
  try {
    return { ok: true, value: open(v1 ? V1 : V2, key, data, stored).toString('utf8') };
  } catch {
    return { ok: false, reason: 'decrypt_failed' };
  }
}
