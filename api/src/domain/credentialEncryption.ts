// #2647 stage 3 — authenticated encryption of compliance credential material.
//
// `sealBytes()` / `openBytes()` are the API's one cipher (AES-256-GCM, key and additional
// authenticated data passed in); `domain/paymentTokenEncryption.ts` (#4688) uses them with a
// key of its own.
//
// The rest is the one place a certificate file and its password are encrypted or decrypted,
// under a 32-byte key from `COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY`
// (base64), with the owning gym and the object key as additional authenticated
// data, so an envelope copied onto another gym's row or object does not decrypt.
//
// Envelope: `GDC1` (4 bytes) | IV (12) | auth tag (16) | ciphertext.
// Plaintext: JSON `{ "pfx": "<base64>", "passphrase": "<string>" }`.
// Nothing here logs, and nothing returns the material except `decryptCredentialMaterial`.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const ENCRYPTION_KEY_ENV = 'COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY';
const MAGIC = Buffer.from('GDC1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface CredentialMaterial {
  pfx: Buffer;
  passphrase: string;
}

/** The key, or null when the variable is unset or not 32 bytes of base64. */
export function parseEncryptionKey(raw: string | undefined | null): Buffer | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const key = Buffer.from(s, 'base64');
  return key.length === 32 ? key : null;
}

export function credentialEncryptionKey(): Buffer | null {
  return parseEncryptionKey(process.env[ENCRYPTION_KEY_ENV]);
}

/** AES-256-GCM: IV (12) | auth tag (16) | ciphertext. */
export function sealBytes(key: Buffer, additionalData: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(additionalData);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

/** Reverses `sealBytes()`. Throws when the bytes are too short, altered, or sealed under another key or data. */
export function openBytes(key: Buffer, additionalData: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < IV_BYTES + TAG_BYTES + 1) throw new Error('Sealed value too short');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(additionalData);
  decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

function aad(gymId: string, objectKey: string): Buffer {
  return Buffer.from(`${gymId}\n${objectKey}`, 'utf8');
}

export function encryptCredentialMaterial(key: Buffer, gymId: string, objectKey: string, m: CredentialMaterial): Buffer {
  const plain = Buffer.from(JSON.stringify({ pfx: m.pfx.toString('base64'), passphrase: m.passphrase }), 'utf8');
  const sealed = sealBytes(key, aad(gymId, objectKey), plain);
  plain.fill(0);
  return Buffer.concat([MAGIC, sealed]);
}

/** Throws when the envelope is malformed, was tampered with, or belongs to another gym or object. */
export function decryptCredentialMaterial(key: Buffer, gymId: string, objectKey: string, envelope: Buffer): CredentialMaterial {
  if (envelope.length < MAGIC.length + IV_BYTES + TAG_BYTES + 1 || !envelope.subarray(0, 4).equals(MAGIC)) {
    throw new Error('Unrecognised credential envelope');
  }
  const plain = openBytes(key, aad(gymId, objectKey), envelope.subarray(MAGIC.length));
  const parsed = JSON.parse(plain.toString('utf8')) as { pfx: string; passphrase: string };
  plain.fill(0);
  return { pfx: Buffer.from(parsed.pfx, 'base64'), passphrase: parsed.passphrase };
}
