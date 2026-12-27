// #4784 — the stored form of the document number and the notes of a Member or Staff record.
//
// Encrypted: `enc:v1:` + base64(IV | auth tag | ciphertext), AES-256-GCM through `sealBytes()`
// under `PERSONAL_DATA_ENCRYPTION_KEY`, with the column, the gym and the record as additional
// authenticated data, so a value copied onto another record does not decrypt.
// Plain: anything else — a row written before the key existed. The prefix is longer than the
// payment tokens' `v1:` because a note is free text and may well start with "v1:".
//
// The document number also has a keyed hash (`documentHash()`), which is what the
// complete-number search compares. Its key is derived from the same variable, never the same key.
//
// Pure: it never logs and is handed its key. The API reads and writes the columns through
// `infra/personal-data.ts`; the operator script through `api/personal-data-backfill.ts`.
import { createHmac, hkdfSync } from 'node:crypto';
import { openBytes, parseEncryptionKey, sealBytes } from './credentialEncryption';
import type { PersonKind } from './personalDataRetention';

export const PERSONAL_DATA_KEY_ENV = 'PERSONAL_DATA_ENCRYPTION_KEY';
const V1 = 'enc:v1:';
const ENCRYPTED = /^enc:v\d+:[A-Za-z0-9+/]+={0,2}$/;

export type ProtectedField = 'document' | 'notes' | 'health_notes';

/** The protected fields of each record. The Health notes (#4786) are a Member's only. */
export const PROTECTED_FIELDS: Record<PersonKind, readonly ProtectedField[]> = {
  member: ['document', 'notes', 'health_notes'],
  staff: ['document', 'notes'],
};

interface ProtectedColumns {
  document: string;
  hash: string;
  notes: string;
  health_notes?: string;
  maxLength: { document: number; notes: number; health_notes?: number };
}

/** The columns of each table, and the longest value each accepts. */
export const PROTECTED_COLUMNS = {
  member: {
    document: 'nif_nie_passport', hash: 'nif_nie_passport_hash', notes: 'notes', health_notes: 'health_notes',
    maxLength: { document: 20, notes: 3000, health_notes: 3000 },
  },
  staff: { document: 'national_id', hash: 'national_id_hash', notes: 'notes', maxLength: { document: 100, notes: 65535 } },
} as const satisfies Record<PersonKind, ProtectedColumns>;

/** The column of one field, for code that goes over `PROTECTED_FIELDS`. */
export function protectedColumn(kind: PersonKind, field: ProtectedField): string {
  const column = (PROTECTED_COLUMNS[kind] as ProtectedColumns)[field];
  if (!column) throw new Error(`${kind} has no protected field ${field}`);
  return column;
}

export function protectedMaxLength(kind: PersonKind, field: ProtectedField): number {
  return (PROTECTED_COLUMNS[kind] as ProtectedColumns).maxLength[field] ?? 0;
}

/** The record a value belongs to. */
export interface PersonRef {
  kind: PersonKind;
  gymId: string;
  id: number;
}

export type UnreadableReason = 'no_key' | 'unknown_version' | 'decrypt_failed';
export type PersonalValueReading = { ok: true; value: string } | { ok: false; reason: UnreadableReason };

export function personalDataKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  return parseEncryptionKey(env[PERSONAL_DATA_KEY_ENV]);
}

/** Whether a stored value claims to be encrypted (whatever its version). */
export function isEncryptedPersonalValue(stored: string): boolean {
  return ENCRYPTED.test(stored);
}

// A gym id is compared without case by MySQL, so a header in another case is the same gym.
const gymPart = (gymId: string) => String(gymId).toLowerCase();

function recordData(ref: PersonRef, field: ProtectedField): Buffer {
  return Buffer.from(`${ref.kind}.${protectedColumn(ref.kind, field)}\n${gymPart(ref.gymId)}\n${Number(ref.id)}`, 'utf8');
}

export function encryptPersonalValue(key: Buffer, ref: PersonRef, field: ProtectedField, value: string): string {
  return V1 + sealBytes(key, recordData(ref, field), Buffer.from(value, 'utf8')).toString('base64');
}

/** The value itself. A plain one is returned as it is, with or without a key. */
export function decryptPersonalValue(key: Buffer | null, ref: PersonRef, field: ProtectedField, stored: string): PersonalValueReading {
  if (!isEncryptedPersonalValue(stored)) return { ok: true, value: stored };
  if (!stored.startsWith(V1)) return { ok: false, reason: 'unknown_version' };
  if (!key) return { ok: false, reason: 'no_key' };
  try {
    const plain = openBytes(key, recordData(ref, field), Buffer.from(stored.slice(V1.length), 'base64'));
    return { ok: true, value: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'decrypt_failed' };
  }
}

/** A document number as it is compared: without spaces, in upper case. */
export function comparableDocument(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

/** The keyed hash of a document number: the same number of one gym always gives the same one. */
export function documentHash(key: Buffer, gymId: string, value: string): string {
  const hashKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'gymdesk document number hash v1', 32));
  return createHmac('sha256', hashKey).update(`${gymPart(gymId)}\n${comparableDocument(value)}`).digest('hex');
}
