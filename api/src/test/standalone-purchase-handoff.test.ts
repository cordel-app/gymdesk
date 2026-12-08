// #4121 stage 2 — a standalone cart of one-time Products that staff hand off to the Members App
// (Save & Pay with Members App) writes no Billing Event and no payment request. Both are created,
// once, when the member taps Pay. Integration against the real stack; only the provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';

let checkoutCalls = 0;
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => {
          checkoutCalls += 1;
          return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
        },
      });
    },
  };
});

import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const staff = (method: 'post' | 'get', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

function asMember(clerk: string, method: 'post' | 'get', path: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
}

async function member(): Promise<{ id: number; clerk: string }> {
  const clerk = `sph-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Hand-off Member', `sph-${uniq()}@test.com`, clerk]);
  return { id: Number(insertId), clerk };
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `SPH-${uniq()}`, amount]);
  return insertId;
}

async function cart(memberId: number, amounts: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const amount of amounts) {
    const res = await staff('post', `/members/${memberId}/product-purchases`).send({ product_id: await product(amount), draft: true });
    expect(res.status).toBe(201);
    ids.push(Number(res.body.purchaseId));
  }
  return ids;
}

/** Staff hand the member's cart off to the Members App; answers the response body. */
async function handOff(memberId: number, body: Record<string, unknown> = { method: 'members_app' }) {
  const res = await staff('post', `/members/${memberId}/product-purchases/checkout`).send(body);
  expect(res.status).toBe(201);
  return res.body;
}

const lineStatus = async (id: number) =>
  (await db.query<any>(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [id])).rows[0]?.status ?? null;
const requestsOf = async (memberId: number) =>
  (await db.query<any>(
    `SELECT id, status, amount, method, page_token, billing_event_id, attempt
       FROM payment_requests WHERE gym_id = ? AND member_id = ? ORDER BY id`, [gymId, memberId])).rows;
const eventsOf = async (memberId: number) =>
  (await db.query<any>(
    'SELECT id, event_type, amount, status, purchase_id, expires_at, attempt_count FROM billing_events WHERE gym_id = ? AND member_id = ? ORDER BY id',
    [gymId, memberId])).rows;
const cartOf = async (memberId: number) =>
  (await db.query<any>('SELECT id, status FROM purchases WHERE gym_id = ? AND owner_member_id = ? ORDER BY id DESC', [gymId, memberId])).rows;

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-webhook-secret';
  gymId = await createTestGym('Standalone hand-off Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('Admin Save & Pay with Members App for a standalone cart (#4121 stage 2)', () => {
  it('leaves the purchase awaiting the member with no Billing Event, payment request or provider call', async () => {
    const m = await member();
    const ids = await cart(m.id, ['12.00', '8.00']);
    const before = checkoutCalls;
    const body = await handOff(m.id);
    expect(body).toMatchObject({ outcome: 'awaiting', billingEventId: null, checkoutUrl: null, amount: 20 });
    expect(checkoutCalls).toBe(before);
    for (const id of ids) expect(await lineStatus(id)).toBe('pending_payment');
    expect(await eventsOf(m.id)).toHaveLength(0);
    expect(await requestsOf(m.id)).toHaveLength(0);
    expect((await cartOf(m.id))[0].status).toBe('pending_payment');
  });

  it('an absent method is the same hand-off', async () => {
    const m = await member();
    await cart(m.id, ['5.00']);
    const body = await handOff(m.id, {});
    expect(body).toMatchObject({ outcome: 'awaiting', billingEventId: null });
    expect(await eventsOf(m.id)).toHaveLength(0);
  });

  it('shows the member the pending purchase with the amount Pay will charge', async () => {
    const m = await member();
    await cart(m.id, ['12.00', '8.00']);
    await handOff(m.id);
    const res = await asMember(m.clerk, 'get', '/me/purchase-history');
    expect(res.status).toBe(200);
    const p = res.body.items[0];
    expect(p).toMatchObject({ status: 'pending_payment', total_amount: '20.00', can_pay: true, can_cancel: true });
    expect(p.billing_events).toHaveLength(0);
  });

  it("the member's Pay writes one Billing Event and one payment request at that amount", async () => {
    const m = await member();
    const ids = await cart(m.id, ['12.00', '8.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    const before = checkoutCalls;
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(res.status).toBe(200);
    expect(res.body.checkoutUrl).toContain('token=');
    expect(checkoutCalls).toBe(before + 1);
    const events = await eventsOf(m.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event_type: 'product_purchase', amount: '20.00', purchase_id: cartId, attempt_count: 1 });
    expect(events[0].expires_at).not.toBeNull();
    const reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ status: 'pending', amount: '20.00', method: 'provider', billing_event_id: events[0].id });
    const { rows: lines } = await db.query<any>(
      'SELECT amount FROM billing_event_lines WHERE billing_event_id = ? ORDER BY id', [events[0].id]);
    expect(lines.map((l: any) => Number(l.amount)).sort((a: number, b: number) => a - b)).toEqual([8, 12]);
    for (const id of ids) expect(await lineStatus(id)).toBe('pending_payment');
  });

  it('a repeated Pay creates no second event, payment request or provider order', async () => {
    const m = await member();
    await cart(m.id, ['30.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    expect((await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`)).status).toBe(200);
    const calls = checkoutCalls;
    const again = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(again.status).toBe(200);
    expect(again.body.checkoutUrl).toContain('token=');
    expect(checkoutCalls).toBe(calls);
    expect(await eventsOf(m.id)).toHaveLength(1);
    expect(await requestsOf(m.id)).toHaveLength(1);
  });

  it('two Pays at the same time write one event and one payment request', async () => {
    const m = await member();
    await cart(m.id, ['14.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    const { payHandedOffPurchase } = await import('../api/cart-checkout');
    const input = { gymId, memberId: m.id, cartId, memberEmail: 'x@test.com', actorName: 'Hand-off Member' };
    const [a, b] = await Promise.all([payHandedOffPurchase(input), payHandedOffPurchase(input)]);
    expect(a?.checkoutUrl).toBeTruthy();
    expect(b?.checkoutUrl).toBe(a?.checkoutUrl);
    expect(await eventsOf(m.id)).toHaveLength(1);
    expect(await requestsOf(m.id)).toHaveLength(1);
  });

  it("Pay from My Products (the line's own route) starts the same payment", async () => {
    const m = await member();
    const [id] = await cart(m.id, ['7.00']);
    await handOff(m.id);
    const res = await asMember(m.clerk, 'post', `/me/purchases/${id}/pay`);
    expect(res.status).toBe(200);
    expect(res.body.checkoutUrl).toContain('token=');
    expect(await eventsOf(m.id)).toHaveLength(1);
    expect(await requestsOf(m.id)).toHaveLength(1);
  });

  it('the paid checkout completes the purchases', async () => {
    const m = await member();
    const [id] = await cart(m.id, ['9.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    const [req] = await requestsOf(m.id);
    const { completeProductPurchase } = await import('../api/me-products');
    await db.transaction(async (tx) => {
      await tx.query("UPDATE payment_requests SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE id = ?", [req.id]);
      await completeProductPurchase(tx as any, gymId, Number(req.id));
    });
    expect(await lineStatus(id)).toBe('active');
  });

  it('the member cancelling before Pay leaves no Billing Event or payment request', async () => {
    const m = await member();
    const [id] = await cart(m.id, ['11.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/cancel`);
    expect(res.status).toBe(200);
    expect(await eventsOf(m.id)).toHaveLength(0);
    expect(await requestsOf(m.id)).toHaveLength(0);
    expect(await lineStatus(id)).not.toBe('pending_payment');
    // Nothing is left awaiting payment, so staff can sell to the member again.
    const { rows } = await db.query<any>(
      "SELECT id FROM purchases WHERE gym_id = ? AND owner_member_id = ? AND status = 'pending_payment'", [gymId, m.id]);
    expect(rows).toHaveLength(0);
  });

  it('is never written off by the cleanup while the member has not paid', async () => {
    const m = await member();
    const [id] = await cart(m.id, ['6.00']);
    await handOff(m.id);
    const { cancelAbandonedPurchases } = await import('../api/me-products');
    await cancelAbandonedPurchases(db, { gymId });
    expect(await lineStatus(id)).toBe('pending_payment');
  });

  it("another member cannot pay or see someone else's hand-off", async () => {
    const m = await member();
    const other = await member();
    await cart(m.id, ['6.00']);
    await handOff(m.id);
    const cartId = Number((await cartOf(m.id))[0].id);
    const res = await asMember(other.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(res.status).toBe(404);
    expect(await eventsOf(m.id)).toHaveLength(0);
  });

  it('cash still settles at once with its Billing Event and completed attempt', async () => {
    const m = await member();
    const [id] = await cart(m.id, ['10.00']);
    const res = await staff('post', `/members/${m.id}/product-purchases/checkout`).send({ method: 'cash' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(res.body.billingEventId).toBeGreaterThan(0);
    expect(await lineStatus(id)).toBe('active');
    expect((await requestsOf(m.id))[0]).toMatchObject({ status: 'completed', method: 'cash' });
  });

  it("the member's own cart checkout still opens its hosted page at once", async () => {
    const m = await member();
    const res0 = await asMember(m.clerk, 'post', '/me/cart/purchases').send({ product_id: await product('4.00') });
    expect(res0.status).toBe(201);
    const res = await asMember(m.clerk, 'post', '/me/cart/checkout').send({});
    expect(res.status).toBe(201);
    expect(res.body.checkoutUrl).toBeTruthy();
    expect(await eventsOf(m.id)).toHaveLength(1);
    expect(await requestsOf(m.id)).toHaveLength(1);
  });
});
