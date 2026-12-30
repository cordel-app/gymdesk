// #4688, #4860 — encrypted stored cards for the tests of each flow that charges one.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import { db } from '../infra/db';
import { PAYMENT_TOKENS_KEY_ENV } from '../domain/paymentTokenEncryption';
import { moveCardsToGymKey, openCard } from '../infra/gym-payment-token-keys';

/** Sets the master key (`undefined`: none) and returns what puts the previous one back. */
export function setPaymentTokensKey(value: string | undefined): () => void {
  const saved = process.env[PAYMENT_TOKENS_KEY_ENV];
  const set = (v: string | undefined) => { if (v === undefined) delete process.env[PAYMENT_TOKENS_KEY_ENV]; else process.env[PAYMENT_TOKENS_KEY_ENV] = v; };
  set(value);
  return () => set(saved);
}

/** Runs the surrounding `describe` with no usable master key. */
export function withoutPaymentTokensKey(): void {
  let restore: () => void;
  beforeAll(() => { restore = setPaymentTokensKey(undefined); });
  afterAll(() => restore());
}

export async function storedCardOf(memberId: number): Promise<any> {
  return (await db.query<any>('SELECT * FROM payment_methods WHERE member_id = ?', [memberId])).rows[0] ?? null;
}

/** What the member's stored card holds, decrypted; null with no card. */
export async function openedCardOf(memberId: number): Promise<{ payment_token: string; sequence_id: string } | null> {
  const card = await storedCardOf(memberId);
  if (!card) return null;
  const opened = await openCard(db, { gymId: card.gym_id, memberId });
  if (!opened?.reading.ok) throw new Error(`The card of member ${memberId} cannot be read`);
  return { payment_token: opened.reading.paymentToken, sequence_id: opened.reading.sequenceId };
}

/** Encrypts the plain cards of the member's gym with the gym's key, this member's among them. */
export async function encryptStoredCardOf(memberId: number): Promise<void> {
  const { gym_id } = await storedCardOf(memberId);
  await db.transaction((tx) => moveCardsToGymKey(tx, gym_id, 'Test', true));
}

/** The member's token is encrypted with a key nobody has. */
export async function makeStoredCardUnreadable(memberId: number): Promise<void> {
  await encryptStoredCardOf(memberId);
  await db.query('UPDATE payment_methods SET payment_token = ? WHERE member_id = ?', [`v2:${randomBytes(60).toString('base64')}`, memberId]);
}
