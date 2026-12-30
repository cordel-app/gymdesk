/**
 * #4828 stages 4 and 5, #4858 — the one place that reads or writes `gym_encryption_keys`.
 *
 * A gym's key is created with the gym. One from before that gets its key from Cordel, or with its
 * first supplier bank account. The current key is the highest version. The raw key exists only in
 * memory, for the call that uses it: it is never returned by a route, logged or audited.
 *
 * Lock order, for a transaction that encrypts or locks more than one account: the supplier, then the key, then its accounts.
 * `rotateGymKey()` takes the key and then every account, so a writer that held an account while it
 * waited for the key would deadlock with it. Reading an IBAN locks the account and never the key:
 * the rotation cannot change or delete the key of an account somebody else has locked.
 */
import {
  FINANCIAL_DATA_KEY_ENV, decryptIban, encryptIban, financialDataMasterKey, formerFinancialDataMasterKey, newGymKey, unwrapGymKey, wrapGymKey, type IbanOwner,
} from '../domain/financialDataEncryption';
import { logger } from '../lib/logger';
import type { Tx } from './db';

/** The deployment has no usable master key: nothing can be encrypted, and nothing is stored in plain text instead. */
export class FinancialDataKeyMissing extends Error {
  readonly status = 503;
  constructor() { super('Bank accounts are not available: this deployment has no encryption key configured.'); }
}

/** A stored value cannot be decrypted right now. What is stored stays as it is. */
export class FinancialDataUnreadable extends Error {
  readonly status = 503;
  constructor() { super('This IBAN cannot be read right now. Nothing was changed.'); }
}

function masterKey(): Buffer {
  const key = financialDataMasterKey();
  if (key) return key;
  logger.error({ variable: FINANCIAL_DATA_KEY_ENV }, 'The financial data key is unset or is not 32 bytes of base64');
  throw new FinancialDataKeyMissing();
}

function openOrFail<T>(what: string, context: object, fn: () => T): T {
  try { return fn(); } catch {
    logger.error(context, `${what} could not be decrypted`);
    throw new FinancialDataUnreadable();
  }
}

/** Opens a stored gym key, also one still wrapped under the master key's former name until its next rotation. */
function unwrap(master: Buffer, gymId: string, version: number, wrapped: string): Buffer {
  try { return unwrapGymKey(master, gymId, version, wrapped); } catch (err) {
    const former = formerFinancialDataMasterKey();
    if (!former) throw err;
    return unwrapGymKey(former, gymId, version, wrapped);
  }
}

/** The deployment can encrypt: the master key exists and has the right size. It says nothing about the stored keys. */
export const canEncryptFinancialData = (): boolean => financialDataMasterKey() !== null;

interface KeyRow { version: number; wrapped_key: string }

/**
 * The gym's keys, oldest first, locked until the transaction ends. Read in ascending order on
 * purpose: a reader that waits here for a rotation goes on to the version the rotation added.
 */
async function lockGymKeys(tx: Tx, gymId: string, lock: 'FOR SHARE' | 'FOR UPDATE'): Promise<KeyRow[]> {
  const { rows } = await tx.query<KeyRow>(
    `SELECT version, wrapped_key FROM gym_encryption_keys WHERE gym_id = ? ORDER BY version ${lock}`, [gymId]);
  return rows;
}

/** Holds off a rotation of the gym's key. A transaction that may re-encrypt an account, or lock two, calls it before locking any. */
export async function holdGymKey(tx: Tx, gymId: string): Promise<void> {
  await lockGymKeys(tx, gymId, 'FOR SHARE');
}

/** The gym's current key. Its row stays share-locked until the transaction ends. `created`: this call created it. */
async function currentGymKey(tx: Tx, gymId: string, actor: string | null): Promise<{ key: Buffer; version: number; created: boolean }> {
  const master = masterKey();
  // Read without a lock first: two first accounts at once would otherwise each hold the gap the
  // other inserts into. The second insert waits for the first and then keeps its key.
  const { rows: existing } = await tx.query('SELECT 1 FROM gym_encryption_keys WHERE gym_id = ? LIMIT 1', [gymId]);
  const candidate = existing[0] ? null : wrapGymKey(master, gymId, 1, newGymKey());
  if (candidate) {
    await tx.query(
      `INSERT INTO gym_encryption_keys (gym_id, version, wrapped_key, created_by) VALUES (?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE version = version`, [gymId, candidate, actor]);
  }
  const row = (await lockGymKeys(tx, gymId, 'FOR SHARE')).at(-1)!;
  const { version, wrapped_key } = row;
  const key = openOrFail('A gym encryption key', { gymId, version }, () => unwrap(master, gymId, version, wrapped_key));
  return { version, key, created: wrapped_key === candidate };
}

/** `keyCreated`: the gym had no key and this call gave it one, which the caller audits. */
export async function sealIban(
  tx: Tx, owner: IbanOwner, iban: string, actor: string | null,
): Promise<{ encrypted: string; version: number; keyCreated: boolean }> {
  const { key, version, created } = await currentGymKey(tx, owner.gymId, actor);
  return { encrypted: encryptIban(key, owner, iban), version, keyCreated: created };
}

/**
 * #4858: gives a gym its first key, in the caller's transaction. The stored value is read back and
 * opened before it counts. A gym that already has a key keeps it: `GymKeyConflict`.
 */
export async function createGymKey(tx: Tx, gymId: string, actor: string | null): Promise<{ version: number }> {
  const master = masterKey();
  const conflict = () => new GymKeyConflict('This gym already has an encryption key. Reload to see it.');
  const { rows: existing } = await tx.query('SELECT 1 FROM gym_encryption_keys WHERE gym_id = ? LIMIT 1', [gymId]);
  if (existing[0]) throw conflict();
  const key = newGymKey();
  try {
    await tx.query('INSERT INTO gym_encryption_keys (gym_id, version, wrapped_key, created_by) VALUES (?, 1, ?, ?)',
      [gymId, wrapGymKey(master, gymId, 1, key), actor]);
  } catch (err) {
    throw (err as { code?: string }).code === 'ER_DUP_ENTRY' ? conflict() : err;
  }
  const saved = await lockGymKeys(tx, gymId, 'FOR SHARE');
  // Another request created a key and rotated it since the first read.
  if (saved.length > 1) throw conflict();
  const opened = openOrFail('A gym encryption key', { gymId, version: 1 }, () => unwrapGymKey(master, gymId, 1, saved[0].wrapped_key));
  if (!opened.equals(key)) throw new FinancialDataUnreadable();
  return { version: 1 };
}

export async function openIban(tx: Tx, owner: IbanOwner, stored: { encrypted: string; version: number }): Promise<string> {
  const master = masterKey();
  const { rows } = await tx.query<{ wrapped_key: string }>(
    'SELECT wrapped_key FROM gym_encryption_keys WHERE gym_id = ? AND version = ?', [owner.gymId, stored.version]);
  const context = { gymId: owner.gymId, supplierId: owner.supplierId, version: stored.version };
  return openOrFail('A supplier IBAN', context, () =>
    decryptIban(unwrap(master, owner.gymId, stored.version, rows[0].wrapped_key), owner, stored.encrypted));
}

// ─── Rotation (#4828 stage 5) ────────────────────────────────────────────────

/** The gym has no key yet, or not the one the operator was looking at. Nothing was changed. */
export class GymKeyConflict extends Error {
  readonly status = 409;
}

export interface GymKeyInfo {
  version: number;
  created_at: string;
  created_by: string | null;
}

/** The current key without its material, and how many bank accounts it protects. */
export async function readGymKeyInfo(on: Pick<Tx, 'query'>, gymId: string): Promise<{ key: GymKeyInfo | null; accounts: number }> {
  const { rows } = await on.query<GymKeyInfo>(
    'SELECT version, created_at, created_by FROM gym_encryption_keys WHERE gym_id = ? ORDER BY version DESC LIMIT 1', [gymId]);
  const { rows: [count] } = await on.query<{ n: number }>('SELECT COUNT(*) AS n FROM supplier_bank_accounts WHERE gym_id = ?', [gymId]);
  return { key: rows[0] ?? null, accounts: Number(count.n) };
}

interface SealedAccount { id: number; supplier_id: number; iban_last4: string; iban_encrypted: string; iban_key_version: number }

/**
 * Replaces the gym's key and re-encrypts every IBAN with the new one, all in the caller's
 * transaction: whatever fails, a crash included, leaves the old key and the old values in place.
 *
 * The old key is deleted only after every stored value was read back and decrypted with the new
 * key as it was stored; the foreign key of `supplier_bank_accounts` refuses to delete one that is
 * still in use. An account that cannot be read stops the rotation. `expectedVersion` is the
 * version the operator saw, so a repeated request does not rotate twice.
 */
export async function rotateGymKey(tx: Tx, gymId: string, expectedVersion: number, actor: string | null): Promise<{ version: number; accounts: number }> {
  const master = masterKey();
  const keys = await lockGymKeys(tx, gymId, 'FOR UPDATE');
  const current = keys.at(-1);
  if (!current) throw new GymKeyConflict('This gym has no encryption key yet. Generate it first.');
  if (current.version !== expectedVersion) throw new GymKeyConflict('The key of this gym has already been rotated. Reload to see the current one.');

  // Also when no account uses it: a key this deployment cannot open is not replaced silently.
  const opened = new Map<number, Buffer>();
  for (const { version, wrapped_key } of keys) {
    opened.set(version, openOrFail('A gym encryption key', { gymId, version }, () => unwrap(master, gymId, version, wrapped_key)));
  }
  // The index keeps the locks on this gym: a scan of the primary key would lock other gyms' accounts.
  const readAccounts = async () => (await tx.query<SealedAccount>(
    `SELECT id, supplier_id, iban_last4, iban_encrypted, iban_key_version
       FROM supplier_bank_accounts FORCE INDEX (supplier_bank_accounts_key_index) WHERE gym_id = ? FOR UPDATE`, [gymId])).rows;
  const ownerOf = (a: SealedAccount): IbanOwner => ({ gymId, supplierId: a.supplier_id, last4: a.iban_last4 });
  const open = (a: SealedAccount, key: Buffer) => openOrFail(
    'A supplier IBAN', { gymId, accountId: a.id, version: a.iban_key_version }, () => decryptIban(key, ownerOf(a), a.iban_encrypted));

  const version = current.version + 1;
  const newKey = newGymKey();
  await tx.query('INSERT INTO gym_encryption_keys (gym_id, version, wrapped_key, created_by) VALUES (?, ?, ?, ?)',
    [gymId, version, wrapGymKey(master, gymId, version, newKey), actor]);

  const plain = new Map<number, string>();
  for (const account of await readAccounts()) {
    const iban = open(account, opened.get(account.iban_key_version)!);
    plain.set(account.id, iban);
    // Not an edit of the account: `modified_*` stay as they are.
    await tx.query('UPDATE supplier_bank_accounts SET iban_encrypted = ?, iban_key_version = ? WHERE id = ? AND gym_id = ?',
      [encryptIban(newKey, ownerOf(account), iban), version, account.id, gymId]);
  }

  const { rows: [saved] } = await tx.query<{ wrapped_key: string }>(
    'SELECT wrapped_key FROM gym_encryption_keys WHERE gym_id = ? AND version = ?', [gymId, version]);
  const savedKey = openOrFail('A gym encryption key', { gymId, version }, () => unwrapGymKey(master, gymId, version, saved.wrapped_key));
  for (const account of await readAccounts()) {
    if (account.iban_key_version !== version || open(account, savedKey) !== plain.get(account.id)) {
      logger.error({ gymId, accountId: account.id, version }, 'A re-encrypted IBAN does not match the original');
      throw new FinancialDataUnreadable();
    }
  }
  await tx.query('DELETE FROM gym_encryption_keys WHERE gym_id = ? AND version < ?', [gymId, version]);
  return { version, accounts: plain.size };
}
