// #4688, #4860 — the operator script's work: stored cards move to their gym's own key.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { encryptStoredPaymentTokens } from '../api/payment-token-backfill';
import { PAYMENT_TOKENS_KEY_ENV, paymentTokensMasterKey } from '../domain/paymentTokenEncryption';
import { sealBytes } from '../domain/credentialEncryption';
import { openedCardOf, setPaymentTokensKey, storedCardOf } from './paymentTokenFixture';

let gyms: string[];
let seq = 0;

async function memberWithToken(gymId: string, token: string | null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Backfill', `ptb-${Date.now()}-${(seq += 1)}@test.com`]);
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand, updated_at)
     VALUES (?, ?, 'monei', ?, ?, '4242', 'visa', '2026-01-02 03:04:05')`, [gymId, insertId, token, token && 'seq-secret']);
  return Number(insertId);
}

/** The member's token as #4688 stored it: directly under the master key. */
async function toFirstForm(gymId: string, memberId: number, key = paymentTokensMasterKey()!): Promise<void> {
  const { payment_token } = await storedCardOf(memberId);
  const sealed = sealBytes(key, Buffer.from(`payment_methods.payment_token\n${gymId}\n${memberId}`), Buffer.from(payment_token));
  await db.query('UPDATE payment_methods SET payment_token = ? WHERE member_id = ?', [`v1:${sealed.toString('base64')}`, memberId]);
}

beforeAll(async () => { gyms = [await createTestGym('Token Backfill Gym'), await createTestGym('Token Backfill Gym 2')]; });
// The backfill covers every gym, so each case starts from an empty table.
beforeEach(async () => {
  await db.query('DELETE FROM payment_methods');
  await db.query('DELETE FROM gym_payment_token_keys');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('encryptStoredPaymentTokens()', () => {
  it("moves every readable card to its gym's key, leaves the rest, and a second run finds nothing to move", async () => {
    const [a, b] = gyms;
    const plain = await memberWithToken(a, 'tok-a');
    const first = await memberWithToken(a, 'tok-b');
    await toFirstForm(a, first);
    const other = await memberWithToken(b, 'tok-c');
    const foreign = await memberWithToken(a, 'tok-foreign');
    await toFirstForm(a, foreign, Buffer.alloc(32, 7));
    const foreignBefore = await storedCardOf(foreign);
    const none = await memberWithToken(a, null);

    expect(await encryptStoredPaymentTokens({ execute: true })).toEqual({ gyms: 2, moved: 3, unreadable: 1 });

    for (const [id, token] of [[plain, 'tok-a'], [first, 'tok-b'], [other, 'tok-c']] as const) {
      const card = await storedCardOf(id);
      expect(card.payment_token + card.sequence_id).not.toMatch(/tok-|seq-/);
      expect(card).toMatchObject({ token_key_version: 1, card_last4: '4242', card_brand: 'visa' });
      expect(new Date(card.updated_at).toISOString()).toBe('2026-01-02T03:04:05.000Z');
      expect(await openedCardOf(id)).toEqual({ payment_token: token, sequence_id: 'seq-secret' });
    }
    const { rows: keys } = await db.query<any>('SELECT gym_id, version, wrapped_key FROM gym_payment_token_keys');
    expect(keys.map((k) => k.gym_id).sort()).toEqual([...gyms].sort());
    expect(await storedCardOf(foreign)).toEqual(foreignBefore);
    expect((await storedCardOf(none)).payment_token).toBeNull();

    const before = await storedCardOf(plain);
    expect(await encryptStoredPaymentTokens({ execute: true })).toEqual({ gyms: 1, moved: 0, unreadable: 1 });
    expect(await storedCardOf(plain)).toEqual(before);
  });

  it('a dry run counts and writes nothing', async () => {
    const id = await memberWithToken(gyms[0], 'tok-dry');
    const before = await storedCardOf(id);
    expect(await encryptStoredPaymentTokens({ execute: false })).toEqual({ gyms: 1, moved: 1, unreadable: 0 });
    expect(await storedCardOf(id)).toEqual(before);
    expect((await db.query('SELECT 1 FROM gym_payment_token_keys')).rows).toEqual([]);
  });

  it(`changes nothing without ${PAYMENT_TOKENS_KEY_ENV}`, async () => {
    const id = await memberWithToken(gyms[0], 'tok-nokey');
    const before = await storedCardOf(id);
    const restore = setPaymentTokensKey(undefined);
    try { await expect(encryptStoredPaymentTokens({ execute: true })).rejects.toThrow(/no encryption key/); } finally { restore(); }
    expect(await storedCardOf(id)).toEqual(before);
  });
});
