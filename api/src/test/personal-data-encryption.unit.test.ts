// #4784 — the stored form of a document number and a note, and the hash the search compares.
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  PERSONAL_DATA_KEY_ENV, comparableDocument, decryptPersonalValue, documentHash, encryptPersonalValue, isEncryptedPersonalValue,
} from '../domain/personalDataEncryption';
import { auditValuesToStore, warnWithoutPersonalDataKey } from '../infra/personal-data';

const KEY = randomBytes(32);
const REF = { kind: 'member' as const, gymId: 'gym-a', id: 7 };

describe('personal value encryption (#4784)', () => {
  it('reads back what it encrypted, and never gives the same text twice', () => {
    const [a, b] = [1, 2].map(() => encryptPersonalValue(KEY, REF, 'notes', 'Lesión de rodilla 🦵'));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^enc:v1:/);
    expect(decryptPersonalValue(KEY, REF, 'notes', a)).toEqual({ ok: true, value: 'Lesión de rodilla 🦵' });
    expect(decryptPersonalValue(KEY, { ...REF, gymId: 'GYM-A' }, 'notes', a).ok).toBe(true);
  });

  it('does not decrypt for another record, gym, table or field, under another key, or altered', () => {
    const stored = encryptPersonalValue(KEY, REF, 'document', '12345678Z');
    const failed = { ok: false, reason: 'decrypt_failed' };
    expect(decryptPersonalValue(KEY, { ...REF, id: 8 }, 'document', stored)).toEqual(failed);
    expect(decryptPersonalValue(KEY, { ...REF, gymId: 'gym-b' }, 'document', stored)).toEqual(failed);
    expect(decryptPersonalValue(KEY, { ...REF, kind: 'staff' }, 'document', stored)).toEqual(failed);
    expect(decryptPersonalValue(KEY, REF, 'notes', stored)).toEqual(failed);
    expect(decryptPersonalValue(randomBytes(32), REF, 'document', stored)).toEqual(failed);
    expect(decryptPersonalValue(KEY, REF, 'document', 'enc:v1:AAAA')).toEqual(failed);
    expect(decryptPersonalValue(null, REF, 'document', stored)).toEqual({ ok: false, reason: 'no_key' });
    expect(decryptPersonalValue(KEY, REF, 'document', stored.replace('v1', 'v2'))).toEqual({ ok: false, reason: 'unknown_version' });
  });

  it.each(['v1: starts on Monday', 'enc:v1: is what the note says', '12345678Z', ''])('reads the plain value %j as it is', (value) => {
    expect(isEncryptedPersonalValue(value)).toBe(false);
    expect(decryptPersonalValue(null, REF, 'notes', value)).toEqual({ ok: true, value });
  });

  it('hashes a number the same whatever its case and spaces, and differently per gym and key', () => {
    expect(comparableDocument(' x 1234567 l ')).toBe('X1234567L');
    const hash = documentHash(KEY, 'gym-a', 'X1234567L');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(documentHash(KEY, 'gym-a', ' x 1234567 l ')).toBe(hash);
    expect(documentHash(KEY, 'gym-b', 'X1234567L')).not.toBe(hash);
    expect(documentHash(randomBytes(32), 'gym-a', 'X1234567L')).not.toBe(hash);
  });
});

describe('the copies in the audit log (#4784)', () => {
  it('masks a document number on any entry, and leaves a masked or anonymized one as it is', () => {
    const store = (values: object) => auditValuesToStore('user_membership', 1, 'gym-a', values);
    expect(store({ member_nif_nie_passport: '12345678Z', price: 40 })).toEqual({ member_nif_nie_passport: '*****678Z', price: 40 });
    expect(store({ member_nif_nie_passport: '*****678Z' })).toEqual({ member_nif_nie_passport: '*****678Z' });
    expect(store({ nif_nie_passport: '[anonymized]', national_id: null })).toEqual({ nif_nie_passport: '[anonymized]', national_id: null });
  });
});

it('warns once at startup when there is no usable key', () => {
  const saved = process.env[PERSONAL_DATA_KEY_ENV];
  try {
    for (const [value, warnings] of [['', 1], ['not-a-key', 1], [KEY.toString('base64'), 0]] as const) {
      process.env[PERSONAL_DATA_KEY_ENV] = value;
      const warn = vi.fn();
      warnWithoutPersonalDataKey({ warn });
      expect(warn).toHaveBeenCalledTimes(warnings);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('not-a-key');
    }
  } finally {
    if (saved === undefined) delete process.env[PERSONAL_DATA_KEY_ENV]; else process.env[PERSONAL_DATA_KEY_ENV] = saved;
  }
});
