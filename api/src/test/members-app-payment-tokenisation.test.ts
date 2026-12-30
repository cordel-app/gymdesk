// #4437 — a first payment the member makes in the Members App opens their MONEI recurring sequence,
// and its completion stores both the token and the sequence id on the payer; a member who already
// holds both opens no new sequence. Integration against the real stack; only the provider's
// `createPaymentRequest` is stubbed (it records what it was asked), and the webhook's signature
// check stays real.
import crypto from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const created: Array<Record<string, unknown>> = [];
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => {
          created.push(p as Record<string, unknown>);
          return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
        },
      });
    },
  };
});

import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';
import { openedCardOf, setPaymentTokensKey, storedCardOf } from './paymentTokenFixture';

const SECRET = 'test-4437-webhook';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const asMember = (clerk: string, method: 'get' | 'post', path: string) => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](`/me/cart${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
};

async function member(): Promise<{ clerk: string; id: number }> {
  const clerk = `tok-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Token Member', `${clerk}@t.com`, clerk]);
  return { clerk, id: insertId };
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `P-${uniq()}`, amount]);
  return insertId;
}

function webhook(orderId: string, status: string, extra: Record<string, unknown> = {}) {
  const raw = JSON.stringify({ id: crypto.randomBytes(12).toString('hex'), orderId, status, ...extra });
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
}

async function checkout(m: { clerk: string }, amount = '25.00') {
  const added = await asMember(m.clerk, 'post', '/purchases').send({ product_id: await product(amount) });
  expect(added.status).toBe(201);
  const res = await asMember(m.clerk, 'post', '/checkout').send({});
  expect(res.status).toBe(201);
  const { rows } = await db.query<any>(
    'SELECT id, provider_order FROM payment_requests WHERE billing_event_id = ?', [res.body.billingEventId]);
  expect(rows).toHaveLength(1);
  return { purchaseId: added.body.purchase_id as number, eventId: res.body.billingEventId as number, order: rows[0].provider_order as string };
}

/** What the stored card holds, decrypted. */
const cardOf = async (memberId: number) => [await openedCardOf(memberId)].filter((c) => c != null);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('Payment Tokenisation Gym');
  await createTestMembership(gymId, 'admin');
});
beforeEach(() => { created.length = 0; });
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('a first Members App payment (#4437)', () => {
  it('opens the recurring sequence on the cart payment and stores the token and the sequence id', async () => {
    const m = await member();
    const { purchaseId, eventId, order } = await checkout(m);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ amount: 2500, startRecurringSequence: true });

    const done = await webhook(order, 'SUCCEEDED', {
      paymentToken: 'tok_first', sequenceId: 'seq_first', paymentMethod: { card: { last4: '4242', brand: 'visa' } },
    });
    expect(done.status).toBe(200);
    expect(await cardOf(m.id)).toEqual([expect.objectContaining({ payment_token: 'tok_first', sequence_id: 'seq_first' })]);
    // Charged once, as the cart's own payment: one request, completed, and the purchase is paid.
    const { rows } = await db.query<any>('SELECT status FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expect(rows.map((r: any) => r.status)).toEqual(['completed']);
    const { rows: p } = await db.query<any>(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [purchaseId]);
    expect(p[0].status).toBe('active');
  });

  it('stores nothing when MONEI returns no sequence id', async () => {
    const m = await member();
    const { order } = await checkout(m);
    await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_only' });
    expect(await cardOf(m.id)).toEqual([]);
  });

  it('opens no new sequence for a member who already holds both values, and keeps their card', async () => {
    const m = await member();
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4)
       VALUES (?, ?, 'monei', 'tok_kept', 'seq_kept', '1111')`, [gymId, m.id]);
    const { order } = await checkout(m);
    expect(created[0].startRecurringSequence).toBe(false);
    await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_new' });
    expect(await cardOf(m.id)).toEqual([expect.objectContaining({ payment_token: 'tok_kept', sequence_id: 'seq_kept' })]);
  });

  it('stores the card from a later delivery when the first settlement carried none', async () => {
    const m = await member();
    const { order } = await checkout(m);
    await webhook(order, 'SUCCEEDED');
    expect(await cardOf(m.id)).toEqual([]);
    await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_late', sequenceId: 'seq_late' });
    expect(await cardOf(m.id)).toEqual([expect.objectContaining({ payment_token: 'tok_late', sequence_id: 'seq_late' })]);
    // A replay with older values never overwrites a stored card.
    await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_old', sequenceId: 'seq_old' });
    expect(await cardOf(m.id)).toEqual([expect.objectContaining({ payment_token: 'tok_late', sequence_id: 'seq_late' })]);
  });
});

describe('a settled card is stored encrypted (#4688, #4860)', () => {
  it('with the key of its gym, which it creates and audits, and still counts as a stored card', async () => {
    const m = await member();
    const { order } = await checkout(m);
    await webhook(order, 'SUCCEEDED', {
      paymentToken: 'tok_enc', sequenceId: 'seq_enc', paymentMethod: { card: { last4: '4242', brand: 'visa' } },
    });
    const card = await storedCardOf(m.id);
    expect(card).toMatchObject({ card_last4: '4242', token_key_version: 1 });
    for (const value of [card.payment_token, card.sequence_id]) expect(value).toMatch(/^v2:/);
    expect(await cardOf(m.id)).toEqual([{ payment_token: 'tok_enc', sequence_id: 'seq_enc' }]);
    // One key for the gym, whatever the number of cards stored, and one audit row.
    const { rows: keys } = await db.query<any>('SELECT version, created_by FROM gym_payment_token_keys WHERE gym_id = ?', [gymId]);
    expect(keys).toEqual([{ version: 1, created_by: 'System' }]);
    const { rows: audit } = await db.query<any>(
      "SELECT action, new_values, source FROM audit_logs WHERE gym_id = ? AND entity_type = 'gym_payment_token_key'", [gymId]);
    expect(audit).toEqual([{ action: 'key_generated', new_values: { version: 1 }, source: 'system' }]);

    created.length = 0;
    await checkout(m);
    expect(created[0].startRecurringSequence).toBe(false);
  });

  it.each([['no master key', undefined], ['a master key of the wrong size', 'c2hvcnQ=']])(
    'records the payment and saves no card, never in plain text, with %s', async (_what, key) => {
      const m = await member();
      const { eventId, order } = await checkout(m);
      const restore = setPaymentTokensKey(key);
      try {
        expect((await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_nokey', sequenceId: 'seq_nokey' })).status).toBe(200);
      } finally { restore(); }
      const { rows } = await db.query<any>('SELECT status FROM payment_requests WHERE billing_event_id = ?', [eventId]);
      expect(rows.map((r: any) => r.status)).toEqual(['completed']);
      expect(await storedCardOf(m.id)).toBeNull();
      // Delivered again once the key is there, the card is saved.
      await webhook(order, 'SUCCEEDED', { paymentToken: 'tok_nokey', sequenceId: 'seq_nokey' });
      expect(await cardOf(m.id)).toEqual([{ payment_token: 'tok_nokey', sequence_id: 'seq_nokey' }]);
    });
});
