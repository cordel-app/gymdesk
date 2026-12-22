// #4688 — an encrypted stored card for the tests of each flow that charges one.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import { db } from '../infra/db';
import { PAYMENT_TOKENS_KEY_ENV, encryptPaymentToken } from '../domain/paymentTokenEncryption';

export const TEST_TOKENS_KEY = randomBytes(32);

/** Configures the key for the surrounding `describe`, and removes it after. */
export function withPaymentTokensKey(): void {
  let saved: string | undefined;
  beforeAll(() => { saved = process.env[PAYMENT_TOKENS_KEY_ENV]; process.env[PAYMENT_TOKENS_KEY_ENV] = TEST_TOKENS_KEY.toString('base64'); });
  afterAll(() => {
    if (saved === undefined) delete process.env[PAYMENT_TOKENS_KEY_ENV]; else process.env[PAYMENT_TOKENS_KEY_ENV] = saved;
  });
}

export async function storedTokenOf(memberId: number): Promise<string | null> {
  const { rows } = await db.query<{ payment_token: string | null }>(
    'SELECT payment_token FROM payment_methods WHERE member_id = ?', [memberId]);
  return rows[0]?.payment_token ?? null;
}

/** Encrypts the member's plain stored token in place; with another key, it can no longer be read. */
export async function encryptStoredCardOf(memberId: number, key: Buffer = TEST_TOKENS_KEY): Promise<string> {
  const { rows } = await db.query<{ gym_id: string; payment_token: string }>(
    'SELECT gym_id, payment_token FROM payment_methods WHERE member_id = ?', [memberId]);
  const value = encryptPaymentToken(key, { gymId: rows[0].gym_id, memberId }, rows[0].payment_token);
  await db.query('UPDATE payment_methods SET payment_token = ? WHERE member_id = ?', [value, memberId]);
  return value;
}

export const makeStoredCardUnreadable = (memberId: number) => encryptStoredCardOf(memberId, randomBytes(32));
