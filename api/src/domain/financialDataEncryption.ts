// #4828 stage 4, #4858 — the stored forms of a gym's financial data key and of a supplier's IBAN.
//
// Two levels, both AES-256-GCM through `sealBytes()`: each gym has a random key of its own, which
// encrypts its IBANs, and that key is stored encrypted ("wrapped") under
// `SUPPLIER_IBAN_ENCRYPTION_KEY`. The additional authenticated data ties a wrapped key to its gym
// and version, and an IBAN to its gym, supplier and last four digits, so a value copied onto
// another row does not decrypt.
//
// Pure: it never logs, and its errors never carry a key or an IBAN. `infra/gym-encryption-keys.ts`
// reads and writes the keys.
import { randomBytes } from 'node:crypto';
import { openBytes, parseEncryptionKey, sealBytes } from './credentialEncryption';

export const FINANCIAL_DATA_KEY_ENV = 'SUPPLIER_IBAN_ENCRYPTION_KEY';
/** #4858: the name the master key had before. It only opens gym keys wrapped under it; nothing is wrapped with it. */
export const FORMER_FINANCIAL_DATA_KEY_ENV = 'FINANCIAL_DATA_ENCRYPTION_KEY';
const V1 = 'v1:';

export function financialDataMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  return parseEncryptionKey(env[FINANCIAL_DATA_KEY_ENV]);
}

export function formerFinancialDataMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  return parseEncryptionKey(env[FORMER_FINANCIAL_DATA_KEY_ENV]);
}

// A gym id is compared without case by MySQL, so a header in another case is the same gym.
const bound = (...parts: (string | number)[]) => Buffer.from(parts.join('\n').toLowerCase(), 'utf8');

const seal = (key: Buffer, data: Buffer, plain: Buffer) => V1 + sealBytes(key, data, plain).toString('base64');

function open(key: Buffer, data: Buffer, stored: string): Buffer {
  if (!stored.startsWith(V1)) throw new Error('Unknown version of an encrypted value');
  return openBytes(key, data, Buffer.from(stored.slice(V1.length), 'base64'));
}

export const newGymKey = (): Buffer => randomBytes(32);

export function wrapGymKey(master: Buffer, gymId: string, version: number, gymKey: Buffer): string {
  return seal(master, bound('gym_encryption_keys', gymId, version), gymKey);
}

/** Throws when the value was altered, belongs to another gym or version, or the master key is not the one it was wrapped with. */
export function unwrapGymKey(master: Buffer, gymId: string, version: number, wrapped: string): Buffer {
  return open(master, bound('gym_encryption_keys', gymId, version), wrapped);
}

/** The row an encrypted IBAN belongs to. */
export interface IbanOwner {
  gymId: string;
  supplierId: number;
  last4: string;
}

const ibanData = (o: IbanOwner) => bound('supplier_bank_accounts.iban', o.gymId, o.supplierId, o.last4);

export function encryptIban(gymKey: Buffer, owner: IbanOwner, iban: string): string {
  return seal(gymKey, ibanData(owner), Buffer.from(iban, 'utf8'));
}

/** Throws when the value was altered, belongs to another row, or was encrypted with another key. */
export function decryptIban(gymKey: Buffer, owner: IbanOwner, stored: string): string {
  return open(gymKey, ibanData(owner), stored).toString('utf8');
}
