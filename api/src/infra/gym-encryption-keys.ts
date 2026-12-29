/**
 * #4828 stage 4 — the one place that reads or writes `gym_encryption_keys`.
 *
 * A gym's key is created the first time it is needed; the current one is the highest version. The
 * raw key exists only in memory, for the call that uses it: it is never returned by a route,
 * logged or audited.
 */
import {
  FINANCIAL_DATA_KEY_ENV, decryptIban, encryptIban, financialDataMasterKey, newGymKey, unwrapGymKey, wrapGymKey, type IbanOwner,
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

/** The gym's current key. Its row stays share-locked until the transaction ends. */
async function currentGymKey(tx: Tx, gymId: string, actor: string | null): Promise<{ key: Buffer; version: number }> {
  const master = masterKey();
  // Read without a lock first: two first accounts at once would otherwise each hold the gap the
  // other inserts into. The second insert waits for the first and then keeps its key.
  const { rows: existing } = await tx.query('SELECT 1 FROM gym_encryption_keys WHERE gym_id = ? LIMIT 1', [gymId]);
  if (!existing[0]) {
    await tx.query(
      `INSERT INTO gym_encryption_keys (gym_id, version, wrapped_key, created_by) VALUES (?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE version = version`, [gymId, wrapGymKey(master, gymId, 1, newGymKey()), actor]);
  }
  const { rows: [row] } = await tx.query<{ version: number; wrapped_key: string }>(
    'SELECT version, wrapped_key FROM gym_encryption_keys WHERE gym_id = ? ORDER BY version DESC LIMIT 1 FOR SHARE', [gymId]);
  const { version, wrapped_key } = row;
  return { version, key: openOrFail('A gym encryption key', { gymId, version }, () => unwrapGymKey(master, gymId, version, wrapped_key)) };
}

export async function sealIban(tx: Tx, owner: IbanOwner, iban: string, actor: string | null): Promise<{ encrypted: string; version: number }> {
  const { key, version } = await currentGymKey(tx, owner.gymId, actor);
  return { encrypted: encryptIban(key, owner, iban), version };
}

export async function openIban(tx: Tx, owner: IbanOwner, stored: { encrypted: string; version: number }): Promise<string> {
  const master = masterKey();
  const { rows } = await tx.query<{ wrapped_key: string }>(
    'SELECT wrapped_key FROM gym_encryption_keys WHERE gym_id = ? AND version = ?', [owner.gymId, stored.version]);
  const context = { gymId: owner.gymId, supplierId: owner.supplierId, version: stored.version };
  return openOrFail('A supplier IBAN', context, () =>
    decryptIban(unwrapGymKey(master, owner.gymId, stored.version, rows[0].wrapped_key), owner, stored.encrypted));
}
