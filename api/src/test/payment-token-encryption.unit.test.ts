// #4688, #4860 — the stored form of a card's MONEI credentials and of the gym key that encrypts them.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sealBytes } from '../domain/credentialEncryption';
import {
  PAYMENT_TOKENS_KEY_ENV, decryptCredential, encryptCredential, unwrapPaymentKey, wrapPaymentKey,
} from '../domain/paymentTokenEncryption';
import { warnWithoutPaymentTokensKey } from '../api/payment-token';

const KEY = randomBytes(32);
const MASTER = randomBytes(32);
const KEYS = { gymKey: KEY, master: MASTER };
const OWNER = { gymId: '0b1c6f0e-0000-4000-8000-00000000000A', memberId: 7 };
const TOKEN = '7cc38b08ff471ccd313ad62b23b9f362b107560b';
const failed = { ok: false, reason: 'decrypt_failed' };

describe('a credential under its gym key', () => {
  it('round-trips, hides the value, and is different every time', () => {
    for (const column of ['payment_token', 'sequence_id'] as const) {
      const a = encryptCredential(KEY, column, OWNER, TOKEN);
      expect(a).toMatch(/^v2:/);
      expect(a).not.toContain(TOKEN);
      expect(encryptCredential(KEY, column, OWNER, TOKEN)).not.toBe(a);
      expect(decryptCredential(KEYS, column, OWNER, a)).toEqual({ ok: true, value: TOKEN });
      expect(decryptCredential(KEYS, column, { ...OWNER, gymId: OWNER.gymId.toLowerCase() }, a)).toEqual({ ok: true, value: TOKEN });
    }
  });

  it('fits its column for the longest value the plain column held', () => {
    expect(encryptCredential(KEY, 'sequence_id', OWNER, 'x'.repeat(255)).length).toBeLessThanOrEqual(512);
  });

  it('is not read under another key, on another column, member or gym, or once altered', () => {
    const v = encryptCredential(KEY, 'payment_token', OWNER, TOKEN);
    expect(decryptCredential({ ...KEYS, gymKey: randomBytes(32) }, 'payment_token', OWNER, v)).toEqual(failed);
    expect(decryptCredential(KEYS, 'sequence_id', OWNER, v)).toEqual(failed);
    expect(decryptCredential(KEYS, 'payment_token', { ...OWNER, memberId: 8 }, v)).toEqual(failed);
    expect(decryptCredential(KEYS, 'payment_token', { ...OWNER, gymId: 'other' }, v)).toEqual(failed);
    const bytes = Buffer.from(v.slice(3), 'base64');
    bytes[bytes.length - 1] ^= 1;
    for (const bad of [`v2:${bytes.toString('base64')}`, 'v2:', v.slice(0, 20)]) {
      expect(decryptCredential(KEYS, 'payment_token', OWNER, bad)).toEqual(failed);
    }
  });

  it('is not read without the gym key, nor in a version this code does not know', () => {
    const v = encryptCredential(KEY, 'payment_token', OWNER, TOKEN);
    expect(decryptCredential({ gymKey: null, master: MASTER }, 'payment_token', OWNER, v)).toEqual({ ok: false, reason: 'no_key' });
    expect(decryptCredential(KEYS, 'payment_token', OWNER, v.replace('v2:', 'v3:'))).toEqual({ ok: false, reason: 'unknown_version' });
  });
});

describe('a card stored before its gym had a key', () => {
  it('reads a plain value as it is', () => {
    expect(decryptCredential({ gymKey: null, master: null }, 'payment_token', OWNER, TOKEN)).toEqual({ ok: true, value: TOKEN });
  });

  it('reads a token as #4688 encrypted it, with the master key alone', () => {
    const data = Buffer.from(`payment_methods.payment_token\n${OWNER.gymId}\n7`, 'utf8');
    const v1 = `v1:${sealBytes(MASTER, data, Buffer.from(TOKEN)).toString('base64')}`;
    expect(decryptCredential({ gymKey: null, master: MASTER }, 'payment_token', OWNER, v1)).toEqual({ ok: true, value: TOKEN });
    expect(decryptCredential({ gymKey: KEY, master: null }, 'payment_token', OWNER, v1)).toEqual({ ok: false, reason: 'no_key' });
    expect(decryptCredential({ gymKey: MASTER, master: KEY }, 'payment_token', OWNER, v1)).toEqual(failed);
  });
});

describe('a wrapped gym key', () => {
  it('opens only with its master key, gym and version', () => {
    const wrapped = wrapPaymentKey(MASTER, OWNER.gymId, 1, KEY);
    expect(wrapped).not.toContain(KEY.toString('base64'));
    expect(unwrapPaymentKey(MASTER, OWNER.gymId, 1, wrapped)).toEqual(KEY);
    expect(() => unwrapPaymentKey(randomBytes(32), OWNER.gymId, 1, wrapped)).toThrow();
    expect(() => unwrapPaymentKey(MASTER, 'other', 1, wrapped)).toThrow();
    expect(() => unwrapPaymentKey(MASTER, OWNER.gymId, 2, wrapped)).toThrow();
  });
});

describe('at startup', () => {
  let saved: string | undefined;
  beforeEach(() => { saved = process.env[PAYMENT_TOKENS_KEY_ENV]; delete process.env[PAYMENT_TOKENS_KEY_ENV]; });
  afterEach(() => { if (saved === undefined) delete process.env[PAYMENT_TOKENS_KEY_ENV]; else process.env[PAYMENT_TOKENS_KEY_ENV] = saved; });

  it('warns without a usable master key, and never prints its value', () => {
    const warn = vi.fn();
    warnWithoutPaymentTokensKey({ warn });
    process.env[PAYMENT_TOKENS_KEY_ENV] = 'too-short';
    warnWithoutPaymentTokensKey({ warn });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('too-short');
    process.env[PAYMENT_TOKENS_KEY_ENV] = MASTER.toString('base64');
    warnWithoutPaymentTokensKey({ warn });
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
