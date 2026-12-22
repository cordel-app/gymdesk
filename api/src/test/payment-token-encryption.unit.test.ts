// #4688 — the stored form of a MONEI payment token.
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PAYMENT_TOKENS_KEY_ENV, decryptPaymentToken, encryptPaymentToken, isEncryptedPaymentToken,
} from '../domain/paymentTokenEncryption';
import {
  PaymentTokenUnreadable, readPaymentToken, storedPaymentToken, warnWithoutPaymentTokensKey,
} from '../api/payment-token';

const KEY = randomBytes(32);
const OWNER = { gymId: '0b1c6f0e-0000-4000-8000-000000000001', memberId: 7 };
const TOKEN = '7cc38b08ff471ccd313ad62b23b9f362b107560b';

afterEach(() => { delete process.env[PAYMENT_TOKENS_KEY_ENV]; });

describe('the encrypted form', () => {
  it('round-trips, hides the token, and is different every time', () => {
    const a = encryptPaymentToken(KEY, OWNER, TOKEN);
    expect(a.startsWith('v1:')).toBe(true);
    expect(a).not.toContain(TOKEN);
    expect(encryptPaymentToken(KEY, OWNER, TOKEN)).not.toBe(a);
    expect(decryptPaymentToken(KEY, OWNER, a)).toEqual({ ok: true, token: TOKEN });
  });

  it('fits the column for the longest token the plain column held', () => {
    expect(encryptPaymentToken(KEY, OWNER, 'x'.repeat(255)).length).toBeLessThanOrEqual(512);
  });

  it('is not read under another key, on another member or gym, or once altered', () => {
    const v = encryptPaymentToken(KEY, OWNER, TOKEN);
    const failed = { ok: false, reason: 'decrypt_failed' };
    expect(decryptPaymentToken(randomBytes(32), OWNER, v)).toEqual(failed);
    expect(decryptPaymentToken(KEY, { ...OWNER, memberId: 8 }, v)).toEqual(failed);
    expect(decryptPaymentToken(KEY, { ...OWNER, gymId: 'other' }, v)).toEqual(failed);
    const bytes = Buffer.from(v.slice(3), 'base64');
    bytes[bytes.length - 1] ^= 1;
    expect(decryptPaymentToken(KEY, OWNER, `v1:${bytes.toString('base64')}`)).toEqual(failed);
    expect(decryptPaymentToken(KEY, OWNER, 'v1:')).toEqual(failed);
    expect(decryptPaymentToken(KEY, OWNER, v.slice(0, 20))).toEqual(failed);
  });

  it('is not read without a key, nor in a version this code does not know', () => {
    const v = encryptPaymentToken(KEY, OWNER, TOKEN);
    expect(decryptPaymentToken(null, OWNER, v)).toEqual({ ok: false, reason: 'no_key' });
    expect(decryptPaymentToken(KEY, OWNER, v.replace('v1:', 'v2:'))).toEqual({ ok: false, reason: 'unknown_version' });
  });

  it('a plain value reads as it is, with or without a key', () => {
    expect(isEncryptedPaymentToken(TOKEN)).toBe(false);
    expect(decryptPaymentToken(KEY, OWNER, TOKEN)).toEqual({ ok: true, token: TOKEN });
    expect(decryptPaymentToken(null, OWNER, TOKEN)).toEqual({ ok: true, token: TOKEN });
  });
});

describe('with the configured key', () => {
  it('stores encrypted with a key and plain without one', () => {
    expect(storedPaymentToken(OWNER, TOKEN)).toBe(TOKEN);
    process.env[PAYMENT_TOKENS_KEY_ENV] = KEY.toString('base64');
    const v = storedPaymentToken(OWNER, TOKEN);
    expect(isEncryptedPaymentToken(v)).toBe(true);
    expect(readPaymentToken(OWNER, v, 'test')).toBe(TOKEN);
  });

  it('an unreadable value throws, and neither the error nor the log carries it', () => {
    const v = encryptPaymentToken(randomBytes(32), OWNER, TOKEN);
    process.env[PAYMENT_TOKENS_KEY_ENV] = KEY.toString('base64');
    const error = vi.fn();
    let thrown: unknown;
    try { readPaymentToken(OWNER, v, 'test', { error }); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(PaymentTokenUnreadable);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls) + String(thrown)).not.toContain(v.slice(3));
  });

  it('warns once at startup without a usable key, and never prints its value', () => {
    const warn = vi.fn();
    warnWithoutPaymentTokensKey({ warn });
    expect(warn).toHaveBeenCalledTimes(1);
    process.env[PAYMENT_TOKENS_KEY_ENV] = 'too-short';
    warnWithoutPaymentTokensKey({ warn });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('too-short');
    process.env[PAYMENT_TOKENS_KEY_ENV] = KEY.toString('base64');
    warnWithoutPaymentTokensKey({ warn });
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
