// #4688 — the operator script's work: plain stored tokens are encrypted, the rest are skipped.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { encryptStoredPaymentTokens } from '../api/payment-token-backfill';
import { decryptPaymentToken } from '../domain/paymentTokenEncryption';
import { TEST_TOKENS_KEY, encryptStoredCardOf, makeStoredCardUnreadable, storedTokenOf } from './paymentTokenFixture';

let gymId: string;
let seq = 0;

async function memberWithToken(token: string | null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Backfill', `ptb-${Date.now()}-${(seq += 1)}@test.com`]);
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand, updated_at)
     VALUES (?, ?, 'monei', ?, 'seq', '4242', 'visa', '2026-01-02 03:04:05')`, [gymId, insertId, token]);
  return Number(insertId);
}

const run = (execute: boolean) => encryptStoredPaymentTokens({ key: TEST_TOKENS_KEY, execute, batchSize: 2 });

beforeAll(async () => { gymId = await createTestGym('Token Backfill Gym'); });
// The backfill covers every gym, so each case starts from an empty table.
beforeEach(async () => { await db.query('DELETE FROM payment_methods'); });
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('encryptStoredPaymentTokens() (#4688)', () => {
  it('encrypts every plain row across batches, skips the rest, and a second run finds nothing', async () => {
    const plain = [await memberWithToken('tok-a'), await memberWithToken('tok-b'), await memberWithToken('tok-c')];
    const done = await memberWithToken('tok-done');
    const doneValue = await encryptStoredCardOf(done);
    const foreign = await memberWithToken('tok-foreign');
    const foreignValue = await makeStoredCardUnreadable(foreign);
    const none = await memberWithToken(null);
    const empty = await memberWithToken('');

    expect(await run(true)).toEqual({ plain: 3, alreadyEncrypted: 2, unreadable: 1 });
    for (const [i, id] of plain.entries()) {
      const stored = (await storedTokenOf(id))!;
      expect(decryptPaymentToken(TEST_TOKENS_KEY, { gymId, memberId: id }, stored)).toEqual({ ok: true, token: `tok-${'abc'[i]}` });
      expect(stored).not.toContain('tok-');
    }
    expect(await storedTokenOf(done)).toBe(doneValue);
    expect(await storedTokenOf(foreign)).toBe(foreignValue);
    expect(await storedTokenOf(none)).toBeNull();
    expect(await storedTokenOf(empty)).toBe('');

    expect(await run(true)).toEqual({ plain: 0, alreadyEncrypted: 5, unreadable: 1 });
  });

  it('keeps every other column, including when the card was stored', async () => {
    const id = await memberWithToken('tok-kept');
    await run(true);
    const { rows } = await db.query<any>(
      `SELECT sequence_id, card_last4, card_brand, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
         FROM payment_methods WHERE member_id = ?`, [id]);
    expect(rows[0]).toEqual({ sequence_id: 'seq', card_last4: '4242', card_brand: 'visa', updated_at: '2026-01-02 03:04:05' });
  });

  it('a dry run counts and writes nothing', async () => {
    const id = await memberWithToken('tok-dry');
    expect(await run(false)).toEqual({ plain: 1, alreadyEncrypted: 0, unreadable: 0 });
    expect(await storedTokenOf(id)).toBe('tok-dry');
  });
});
