// #4828 stage 4 — IBAN and BIC checks, and the encryption of a gym's key and of an IBAN.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptIban, encryptIban, financialDataMasterKey, newGymKey, unwrapGymKey, wrapGymKey,
} from '../domain/financialDataEncryption';
import { isValidBic, isValidIban, normalizeIban } from '../domain/iban';

const IBAN = 'ES9121000418450200051332';

describe('IBAN and BIC', () => {
  // The examples of the IBAN registry.
  it.each([IBAN, 'DE89370400440532013000', 'GB29NWBK60161331926819', 'FR1420041010050500013M02606', 'NO9386011117947', 'MT84MALT011000012345MTLCAST001S'])(
    'accepts %s', (iban) => expect(isValidIban(iban)).toBe(true));

  it.each([
    ['one digit changed', 'ES9121000418450200051333'], ['two digits swapped', 'ES9121000418450200053132'],
    ['a digit missing', 'ES912100041845020005133'], ['an unknown country', 'XX9121000418450200051332'], ['empty', ''],
  ])('refuses %s', (_why, iban) => expect(isValidIban(iban)).toBe(false));

  it('reads one as it is printed', () => {
    expect(normalizeIban(' es91 2100-0418 4502 0005 1332 ')).toBe(IBAN);
  });

  it('checks the shape of a BIC', () => {
    for (const bic of ['CAIXESBB', 'CAIXESBBXXX']) expect(isValidBic(bic)).toBe(true);
    for (const bic of ['CAIXESB', 'CAIXESBBXX', 'CAIX12BB']) expect(isValidBic(bic)).toBe(false);
  });
});

describe('financial data encryption', () => {
  const master = randomBytes(32);
  const owner = { gymId: 'gym-a', supplierId: 7, last4: '1332' };

  it('gives back the gym key only for its gym, version and master key', () => {
    const key = newGymKey();
    const wrapped = wrapGymKey(master, 'gym-a', 1, key);
    expect(wrapped).not.toContain(key.toString('base64'));
    expect(unwrapGymKey(master, 'GYM-A', 1, wrapped).equals(key)).toBe(true);
    expect(() => unwrapGymKey(master, 'gym-b', 1, wrapped)).toThrow();
    expect(() => unwrapGymKey(master, 'gym-a', 2, wrapped)).toThrow();
    expect(() => unwrapGymKey(randomBytes(32), 'gym-a', 1, wrapped)).toThrow();
  });

  it('gives back an IBAN only for its own row and key', () => {
    const key = newGymKey();
    const stored = encryptIban(key, owner, IBAN);
    expect(encryptIban(key, owner, IBAN)).not.toBe(stored);
    expect(decryptIban(key, owner, stored)).toBe(IBAN);
    for (const other of [{ ...owner, gymId: 'gym-b' }, { ...owner, supplierId: 8 }, { ...owner, last4: '0000' }]) {
      expect(() => decryptIban(key, other, stored)).toThrow();
    }
    expect(() => decryptIban(newGymKey(), owner, stored)).toThrow();
    const altered = Buffer.from(stored.slice(3), 'base64');
    altered[altered.length - 1] ^= 1;
    expect(() => decryptIban(key, owner, `v1:${altered.toString('base64')}`)).toThrow();
  });

  it('takes only 32 bytes of base64 as the master key', () => {
    expect(financialDataMasterKey({ SUPPLIER_IBAN_ENCRYPTION_KEY: master.toString('base64') })?.equals(master)).toBe(true);
    expect(financialDataMasterKey({ SUPPLIER_IBAN_ENCRYPTION_KEY: 'short' })).toBeNull();
    expect(financialDataMasterKey({})).toBeNull();
    // The former name is never the master key.
    expect(financialDataMasterKey({ FINANCIAL_DATA_ENCRYPTION_KEY: master.toString('base64') })).toBeNull();
  });
});
