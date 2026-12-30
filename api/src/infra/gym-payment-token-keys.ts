/**
 * #4860 — the one place that reads or writes `gym_payment_token_keys`, and that moves a stored
 * card's MONEI credentials (`payment_methods.payment_token` and `sequence_id`) from one key to
 * another. `api/payment-token.ts` is what a charge and a settlement call.
 *
 * A gym's key is generated from Cordel, or with the first card saved in the gym. The current key
 * is the highest version. The raw key exists only in memory, for the call that uses it: it is
 * never returned by a route, logged or audited.
 *
 * Lock order: the key, then the cards. `rotatePaymentKey()` takes the key and then every card of
 * the gym, so a writer that held a card while it waited for the key would deadlock with it. A
 * charge only reads, without locks, and gets the card and its key from one statement, so it never
 * sees one without the other.
 */
import {
  PAYMENT_TOKENS_KEY_ENV, decryptCredential, encryptCredential, isGymKeyForm, newPaymentKey, paymentTokensMasterKey,
  unwrapPaymentKey, wrapPaymentKey, type CardCredentials, type CredentialColumn, type TokenOwner, type TokenReading,
} from '../domain/paymentTokenEncryption';
import { logger } from '../lib/logger';
import type { Tx } from './db';

type Q = Pick<Tx, 'query'>;

/** The deployment has no usable master key: nothing can be encrypted, and nothing is stored in plain text instead. */
export class PaymentTokensKeyMissing extends Error {
  readonly status = 503;
  constructor() { super('Payment credentials cannot be encrypted: this deployment has no encryption key configured.'); }
}

/** A stored key or card cannot be decrypted right now. What is stored stays as it is. */
export class PaymentKeyUnreadable extends Error {
  readonly status = 503;
  constructor() { super('A stored key or card cannot be read right now. Nothing was changed.'); }
}

/** The gym has no key yet, already has one, or not the one the operator was looking at. Nothing was changed. */
export class PaymentKeyConflict extends Error {
  readonly status = 409;
}

function masterKey(): Buffer {
  const key = paymentTokensMasterKey();
  if (key) return key;
  logger.error({ variable: PAYMENT_TOKENS_KEY_ENV }, 'The payment tokens key is unset or is not 32 bytes of base64');
  throw new PaymentTokensKeyMissing();
}

function unwrapOrFail(master: Buffer, gymId: string, version: number, wrapped: string): Buffer {
  try { return unwrapPaymentKey(master, gymId, version, wrapped); } catch {
    logger.error({ gymId, version }, 'A gym payment tokens key could not be decrypted');
    throw new PaymentKeyUnreadable();
  }
}

/** The deployment can encrypt: the master key exists and has the right size. It says nothing about the stored keys. */
export const canEncryptPaymentTokens = (): boolean => paymentTokensMasterKey() !== null;

interface KeyRow { version: number; wrapped_key: string }

/** The gym's keys, oldest first, so a reader that waits here for a rotation goes on to the version it added. */
async function lockKeys(tx: Tx, gymId: string, lock: 'FOR SHARE' | 'FOR UPDATE'): Promise<KeyRow[]> {
  const { rows } = await tx.query<KeyRow>(
    `SELECT version, wrapped_key FROM gym_payment_token_keys WHERE gym_id = ? ORDER BY version ${lock}`, [gymId]);
  return rows;
}

const insertKey = (tx: Tx, gymId: string, version: number, wrapped: string, actor: string | null, onDuplicate = '') => tx.query(
  `INSERT INTO gym_payment_token_keys (gym_id, version, wrapped_key, created_by) VALUES (?, ?, ?, ?) ${onDuplicate}`,
  [gymId, version, wrapped, actor]);

// Read without a lock: two first keys at once would otherwise each hold the gap the other inserts into.
async function hasKey(tx: Tx, gymId: string): Promise<boolean> {
  const { rows } = await tx.query('SELECT 1 FROM gym_payment_token_keys WHERE gym_id = ? LIMIT 1', [gymId]);
  return rows.length > 0;
}

/** The gym's current key, share-locked until the transaction ends. `created`: this call created it. */
async function currentKey(tx: Tx, gymId: string, actor: string | null): Promise<{ key: Buffer; version: number; created: boolean }> {
  const master = masterKey();
  const candidate = (await hasKey(tx, gymId)) ? null : wrapPaymentKey(master, gymId, 1, newPaymentKey());
  // A second first card waits here for the first one and then uses its key.
  if (candidate) await insertKey(tx, gymId, 1, candidate, actor, 'ON DUPLICATE KEY UPDATE version = version');
  const { version, wrapped_key } = (await lockKeys(tx, gymId, 'FOR SHARE')).at(-1)!;
  return { version, key: unwrapOrFail(master, gymId, version, wrapped_key), created: wrapped_key === candidate };
}

// ─── Cards ───────────────────────────────────────────────────────────────────

export interface SealedCard {
  payment_token: string;
  sequence_id: string;
  token_key_version: number;
  /** The gym had no key and this call gave it one, which the caller audits. */
  keyCreated: boolean;
}

/** A card's credentials as they are stored. The caller writes them in the same transaction. */
export async function sealCard(tx: Tx, owner: TokenOwner, card: CardCredentials, actor: string | null): Promise<SealedCard> {
  const { key, version, created } = await currentKey(tx, owner.gymId, actor);
  return {
    payment_token: encryptCredential(key, 'payment_token', owner, card.paymentToken),
    sequence_id: encryptCredential(key, 'sequence_id', owner, card.sequenceId),
    token_key_version: version,
    keyCreated: created,
  };
}

/** The member's card on file with both credentials, decrypted, or why it cannot be. `null` with no such card. */
export async function openCard(on: Q, owner: TokenOwner): Promise<{ reading: TokenReading; provider: string } | null> {
  const { rows: [card] } = await on.query<{
    payment_token: string; sequence_id: string; provider: string; token_key_version: number | null; wrapped_key: string | null;
  }>(
    `SELECT pm.payment_token, pm.sequence_id, pm.provider, pm.token_key_version, k.wrapped_key
       FROM payment_methods pm
       LEFT JOIN gym_payment_token_keys k ON k.gym_id = pm.gym_id AND k.version = pm.token_key_version
      WHERE pm.gym_id = ? AND pm.member_id = ? AND pm.payment_token <> '' AND pm.sequence_id <> ''
      ORDER BY COALESCE(pm.updated_at, pm.created_at) DESC, pm.id DESC LIMIT 1`, [owner.gymId, owner.memberId]);
  if (!card) return null;
  const master = paymentTokensMasterKey();
  let gymKey: Buffer | null = null;
  if (master && card.wrapped_key) {
    try { gymKey = unwrapPaymentKey(master, owner.gymId, card.token_key_version!, card.wrapped_key); } catch {
      return { provider: card.provider, reading: { ok: false, reason: 'decrypt_failed' } };
    }
  }
  const token = decryptCredential({ gymKey, master }, 'payment_token', owner, card.payment_token);
  const sequence = decryptCredential({ gymKey, master }, 'sequence_id', owner, card.sequence_id);
  const failed = !token.ok ? token : !sequence.ok ? sequence : null;
  return {
    provider: card.provider,
    reading: failed ?? { ok: true, paymentToken: (token as { value: string }).value, sequenceId: (sequence as { value: string }).value },
  };
}

interface StoredCard {
  id: number;
  member_id: number;
  payment_token: string | null;
  sequence_id: string | null;
  token_key_version: number | null;
}

const COLUMNS: readonly CredentialColumn[] = ['payment_token', 'sequence_id'];
/** A card with something to encrypt. */
const HAS_CREDENTIALS_SQL = "(payment_token <> '' OR sequence_id <> '')";
/** Of those, one not wholly encrypted with its gym's key. */
const NOT_ON_GYM_KEY_SQL = `${HAS_CREDENTIALS_SQL} AND (token_key_version IS NULL
  OR (payment_token <> '' AND payment_token NOT LIKE 'v2:%') OR (sequence_id <> '' AND sequence_id NOT LIKE 'v2:%'))`;

// The index keeps the locks on this gym's rows.
async function lockCards(tx: Tx, gymId: string): Promise<StoredCard[]> {
  const { rows } = await tx.query<StoredCard>(
    `SELECT id, member_id, payment_token, sequence_id, token_key_version
       FROM payment_methods FORCE INDEX (payment_methods_token_key_index)
      WHERE gym_id = ? AND ${HAS_CREDENTIALS_SQL} FOR UPDATE`, [gymId]);
  return rows;
}

type Plain = Partial<Record<CredentialColumn, string>>;

/** What a stored card holds, or `null` when any of it cannot be read. */
function openStored(gymId: string, card: StoredCard, keys: Map<number, Buffer>, master: Buffer): Plain | null {
  const gymKey = card.token_key_version == null ? null : keys.get(card.token_key_version) ?? null;
  const plain: Plain = {};
  for (const column of COLUMNS) {
    const stored = card[column];
    if (!stored) continue;
    const read = decryptCredential({ gymKey, master }, column, { gymId, memberId: card.member_id }, stored);
    if (!read.ok) {
      logger.error({ gymId, cardId: card.id, column, reason: read.reason }, 'A stored card could not be decrypted');
      return null;
    }
    plain[column] = read.value;
  }
  return plain;
}

/**
 * Encrypts `cards` with the gym's key `version`, then reads the key and every one of them back and
 * compares it with what it held: one difference throws, and the caller's transaction undoes it all.
 */
async function moveCards(tx: Tx, gymId: string, cards: Map<number, { card: StoredCard; plain: Plain }>, version: number, key: Buffer, master: Buffer): Promise<void> {
  for (const { card, plain } of cards.values()) {
    const owner = { gymId, memberId: card.member_id };
    const sealed = (column: CredentialColumn) => (plain[column] == null ? card[column] : encryptCredential(key, column, owner, plain[column]!));
    // Not a new card: `updated_at`, when the card on file was stored, stays as it is.
    await tx.query('UPDATE payment_methods SET payment_token = ?, sequence_id = ?, token_key_version = ? WHERE id = ? AND gym_id = ?',
      [sealed('payment_token'), sealed('sequence_id'), version, card.id, gymId]);
  }
  const savedKey = (await lockKeys(tx, gymId, 'FOR SHARE')).find((k) => k.version === version);
  if (!savedKey) throw new PaymentKeyUnreadable();
  const saved = new Map([[version, unwrapOrFail(master, gymId, version, savedKey.wrapped_key)]]);
  if (!saved.get(version)!.equals(key)) throw new PaymentKeyUnreadable();
  let checked = 0;
  for (const now of await lockCards(tx, gymId)) {
    const moved = cards.get(now.id);
    if (!moved) continue;
    const read = now.token_key_version === version && COLUMNS.every((c) => !now[c] || isGymKeyForm(now[c]!)) ? openStored(gymId, now, saved, master) : null;
    if (!read || COLUMNS.some((c) => read[c] !== moved.plain[c])) {
      logger.error({ gymId, cardId: now.id, version }, 'A re-encrypted card does not match the original');
      throw new PaymentKeyUnreadable();
    }
    checked += 1;
  }
  if (checked !== cards.size) throw new PaymentKeyUnreadable();
}

/** Every card of the gym with what it holds. One that cannot be read throws. */
async function openAllCards(tx: Tx, gymId: string, keys: Map<number, Buffer>, master: Buffer) {
  const cards = new Map<number, { card: StoredCard; plain: Plain }>();
  for (const card of await lockCards(tx, gymId)) {
    const plain = openStored(gymId, card, keys, master);
    if (!plain) throw new PaymentKeyUnreadable();
    cards.set(card.id, { card, plain });
  }
  return cards;
}

// ─── Cordel → Gyms → Financial Data Security ─────────────────────────────────

export interface PaymentKeyInfo {
  version: number;
  created_at: string;
  created_by: string | null;
}

/** The current key without its material, how many saved cards the gym has, and how many are not on a key of the gym yet. */
export async function readPaymentKeyInfo(on: Q, gymId: string): Promise<{ key: PaymentKeyInfo | null; cards: number; cards_pending: number }> {
  const { rows } = await on.query<PaymentKeyInfo>(
    'SELECT version, created_at, created_by FROM gym_payment_token_keys WHERE gym_id = ? ORDER BY version DESC LIMIT 1', [gymId]);
  const { rows: [count] } = await on.query<{ n: number; pending: number | null }>(
    `SELECT COUNT(*) AS n, SUM(${NOT_ON_GYM_KEY_SQL}) AS pending FROM payment_methods WHERE gym_id = ? AND ${HAS_CREDENTIALS_SQL}`, [gymId]);
  return { key: rows[0] ?? null, cards: Number(count.n), cards_pending: Number(count.pending ?? 0) };
}

/**
 * Gives a gym its first key and encrypts the cards it already has with it, all in the caller's
 * transaction. A gym that has a key keeps it. One card that cannot be read stops it.
 */
export async function generatePaymentKey(tx: Tx, gymId: string, actor: string | null): Promise<{ version: number; cards: number }> {
  const master = masterKey();
  const conflict = () => new PaymentKeyConflict('This gym already has an encryption key. Reload to see it.');
  if (await hasKey(tx, gymId)) throw conflict();
  const key = newPaymentKey();
  try {
    await insertKey(tx, gymId, 1, wrapPaymentKey(master, gymId, 1, key), actor);
  } catch (err) {
    throw (err as { code?: string }).code === 'ER_DUP_ENTRY' ? conflict() : err;
  }
  // Another request may have created a key and rotated it since the first read.
  if ((await lockKeys(tx, gymId, 'FOR UPDATE')).length > 1) throw conflict();
  const cards = await openAllCards(tx, gymId, new Map(), master);
  await moveCards(tx, gymId, cards, 1, key, master);
  return { version: 1, cards: cards.size };
}

/**
 * Replaces the gym's key and encrypts every saved card with the new one, whatever form it was in,
 * all in the caller's transaction: whatever fails, a crash included, leaves the old key and the
 * old values in place.
 *
 * The old key is deleted only after every card was read back and compared (`moveCards()`); the
 * foreign key of `payment_methods` refuses to delete one that is still in use. A card that cannot
 * be read stops the rotation. `expectedVersion` is the version the operator saw, so a repeated
 * request does not rotate twice.
 */
export async function rotatePaymentKey(tx: Tx, gymId: string, expectedVersion: number, actor: string | null): Promise<{ version: number; cards: number }> {
  const master = masterKey();
  const keys = await lockKeys(tx, gymId, 'FOR UPDATE');
  const current = keys.at(-1);
  if (!current) throw new PaymentKeyConflict('This gym has no encryption key yet. Generate it first.');
  if (current.version !== expectedVersion) throw new PaymentKeyConflict('The key of this gym has already been rotated. Reload to see the current one.');

  // Also when no card uses it: a key this deployment cannot open is not replaced silently.
  const opened = new Map(keys.map((k) => [k.version, unwrapOrFail(master, gymId, k.version, k.wrapped_key)]));
  const cards = await openAllCards(tx, gymId, opened, master);
  const version = current.version + 1;
  const key = newPaymentKey();
  await insertKey(tx, gymId, version, wrapPaymentKey(master, gymId, version, key), actor);
  await moveCards(tx, gymId, cards, version, key, master);
  await tx.query('DELETE FROM gym_payment_token_keys WHERE gym_id = ? AND version < ?', [gymId, version]);
  return { version, cards: cards.size };
}

// ─── The operator script (`scripts/encrypt-payment-tokens.ts`) ───────────────

/** The gyms with a card that is not on its gym's key. */
export async function gymsWithCardsToMove(on: Q): Promise<string[]> {
  const { rows } = await on.query<{ gym_id: string }>(`SELECT DISTINCT gym_id FROM payment_methods WHERE ${NOT_ON_GYM_KEY_SQL} ORDER BY gym_id`);
  return rows.map((r) => r.gym_id);
}

/**
 * Moves the gym's cards that are not on its key to its current key, creating the key if it has
 * none. A card that cannot be read is counted and left as it is. With `write: false` it only counts.
 */
export async function moveCardsToGymKey(
  tx: Tx, gymId: string, actor: string | null, write: boolean,
): Promise<{ moved: number; unreadable: number; keyCreated: number | null }> {
  const master = masterKey();
  const current = write ? await currentKey(tx, gymId, actor) : null;
  const keys = new Map((await lockKeys(tx, gymId, 'FOR SHARE')).map((k) => [k.version, unwrapOrFail(master, gymId, k.version, k.wrapped_key)]));
  const cards = new Map<number, { card: StoredCard; plain: Plain }>();
  let unreadable = 0;
  for (const card of await lockCards(tx, gymId)) {
    if (card.token_key_version != null && COLUMNS.every((c) => !card[c] || isGymKeyForm(card[c]!))) continue;
    const plain = openStored(gymId, card, keys, master);
    if (plain) cards.set(card.id, { card, plain });
    else unreadable += 1;
  }
  if (current) await moveCards(tx, gymId, cards, current.version, current.key, master);
  return { moved: cards.size, unreadable, keyCreated: current?.created ? current.version : null };
}
