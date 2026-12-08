// #4121 stage 2 — staff sending standalone one-time Products to the Members App write no Billing
// Event and no payment attempt; the member's Pay writes them, once.
//
// Integration: real Express + MySQL. The purchases are created the real way (staff add them to the
// member's cart, or buy one directly), the hand-off is the staff route, and the member acts as
// themself. Only the payment provider is stubbed, and it counts the orders it was asked for.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';

const providerOrders: string[] = [];
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => {
          providerOrders.push(p.orderId);
          return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
        },
      });
    },
  };
});

import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const staff = (method: 'get' | 'post', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const one = async (sql: string, params: unknown[]) => (await db.query<any>(sql, params)).rows[0];

function asMember(clerk: string, method: 'get' | 'post', path: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
}

async function memberWithLogin(): Promise<{ id: number; clerk: string }> {
  const clerk = `hand-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Handed Buyer', `hand-${uniq()}@test.com`, clerk]);
  return { id: Number(insertId), clerk };
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 0, 'EUR', ?, 'inclusive')`,
    [gymId, `Handoff Product ${uniq()}`, amount]);
  return Number(insertId);
}

/** Staff put one-time Products in the member's cart (drafts), as the Admin's Add Product does. */
async function cart(memberId: number, amounts: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const a of amounts) {
    const res = await staff('post', `/members/${memberId}/product-purchases`).send({ product_id: await product(a), draft: true });
    expect(res.status).toBe(201);
    ids.push(Number(res.body.purchaseId));
  }
  return ids;
}

const financial = async (memberId: number) => ({
  events: Number((await one('SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ? AND member_id = ?', [gymId, memberId])).n),
  requests: Number((await one('SELECT COUNT(*) AS n FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, memberId])).n),
});

/** The checkout purchase (`purchases`) a pending line belongs to. */
const checkoutOf = async (lineId: number) => Number((await one(
  `SELECT purchase_id FROM product_oneoff_snapshots WHERE gym_id = ? AND source_id = ?`, [gymId, lineId])).purchase_id);
const lineStatus = async (lineId: number) => (await one(
  `SELECT status FROM product_oneoff_snapshots WHERE gym_id = ? AND source_id = ?`, [gymId, lineId]))?.status ?? null;

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-standalone-handoff';
  gymId = await createTestGym('Standalone Purchase Handoff');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('staff Save & Pay of a standalone cart to the Members App', () => {
  it('leaves the purchases Pending Payment with no Billing Event, no attempt and no provider call', async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['10.00', '5.50']);
    const orders = providerOrders.length;
    const res = await staff('post', `/members/${m.id}/product-purchases/checkout`).send({ method: 'members_app' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'awaiting', billingEventId: null, checkoutUrl: null, amount: 15.5 });
    expect(providerOrders.length).toBe(orders);
    expect(await financial(m.id)).toEqual({ events: 0, requests: 0 });
    for (const id of ids) expect(await lineStatus(id)).toBe('pending_payment');
    const purchaseId = await checkoutOf(ids[0]);
    expect(await checkoutOf(ids[1])).toBe(purchaseId);
    expect((await one('SELECT status FROM purchases WHERE id = ?', [purchaseId])).status).toBe('pending_payment');

    // The member sees what Pay will charge, from the lines' frozen amounts.
    const history = await asMember(m.clerk, 'get', '/me/purchase-history');
    const row = history.body.items.find((i: any) => i.id === purchaseId);
    expect(row).toMatchObject({ status: 'pending_payment', total_amount: '15.50', can_pay: true, can_cancel: true });
  });

  it("the member's Pay writes one Billing Event and one attempt at the shown amount, linked to the lines", async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['12.00', '3.00']);
    await staff('post', `/members/${m.id}/product-purchases/checkout`).send({});
    const purchaseId = await checkoutOf(ids[0]);
    const orders = providerOrders.length;

    const pay = await asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`);
    expect(pay.status).toBe(200);
    expect(typeof pay.body.checkoutUrl).toBe('string');
    expect(providerOrders.length).toBe(orders + 1);
    expect(await financial(m.id)).toEqual({ events: 1, requests: 1 });
    const ev = await one(
      `SELECT id, amount, event_type, purchase_id, expires_at FROM billing_events WHERE gym_id = ? AND member_id = ?`, [gymId, m.id]);
    expect(ev).toMatchObject({ event_type: 'product_purchase', purchase_id: purchaseId });
    expect(Number(ev.amount)).toBeCloseTo(15, 2);
    // #3865: the 24 hours start with the member's Pay.
    expect(ev.expires_at).not.toBeNull();
    const pr = await one('SELECT amount, status, billing_event_id, attempt FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, m.id]);
    expect(pr).toMatchObject({ status: 'pending', billing_event_id: ev.id, attempt: 1 });
    expect(Number(pr.amount)).toBeCloseTo(15, 2);
    const lines = (await db.query<any>('SELECT amount FROM billing_event_lines WHERE billing_event_id = ?', [ev.id])).rows;
    expect(lines.map((l: any) => Number(l.amount)).sort((a: number, b: number) => a - b)).toEqual([3, 12]);
    const links = Number((await one(
      `SELECT COUNT(*) AS n FROM billing_event_oneoff_snapshots j JOIN product_oneoff_snapshots s ON s.id = j.product_oneoff_snapshot_id
        WHERE j.billing_event_id = ?`, [ev.id])).n);
    expect(links).toBe(2);
  });

  it('a repeated Pay reuses the attempt: no second Billing Event, request or provider order', async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['9.00']);
    await staff('post', `/members/${m.id}/product-purchases/checkout`).send({});
    const purchaseId = await checkoutOf(ids[0]);
    expect((await asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`)).status).toBe(200);
    const orders = providerOrders.length;
    const again = await asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`);
    expect(again.status).toBe(200);
    expect(providerOrders.length).toBe(orders);
    expect(await financial(m.id)).toEqual({ events: 1, requests: 1 });
  });

  it('two concurrent Pays write one Billing Event and one attempt', async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['7.00']);
    await staff('post', `/members/${m.id}/product-purchases/checkout`).send({});
    const purchaseId = await checkoutOf(ids[0]);
    const results = await Promise.all([
      asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`),
      asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`),
    ]);
    expect(results.map((r: any) => r.status)).toEqual([200, 200]);
    expect(await financial(m.id)).toEqual({ events: 1, requests: 1 });
  });

  it('cancelling before Pay leaves no Billing Event or attempt', async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['6.00']);
    await staff('post', `/members/${m.id}/product-purchases/checkout`).send({});
    const purchaseId = await checkoutOf(ids[0]);
    const cancel = await asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/cancel`);
    expect(cancel.status).toBe(200);
    expect(await financial(m.id)).toEqual({ events: 0, requests: 0 });
    expect(await lineStatus(ids[0])).not.toBe('pending_payment');
    expect((await asMember(m.clerk, 'post', `/me/purchase-history/${purchaseId}/pay`)).status).toBe(404);
  });

  it('cash keeps its behaviour: one completed attempt and the purchases are the member’s at once', async () => {
    const m = await memberWithLogin();
    const ids = await cart(m.id, ['4.00']);
    const res = await staff('post', `/members/${m.id}/product-purchases/checkout`).send({ method: 'cash' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(await financial(m.id)).toEqual({ events: 1, requests: 1 });
    expect(await lineStatus(ids[0])).toBe('active');
  });
});

describe('a staff one-time purchase for the Members App', () => {
  it('is written Pending Payment with no event; the member pays it from My Products once', async () => {
    const m = await memberWithLogin();
    const res = await staff('post', `/members/${m.id}/product-purchases`).send({ product_id: await product('20.00') });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'one_time', checkoutUrl: null });
    const lineId = Number(res.body.purchaseId);
    expect(await lineStatus(lineId)).toBe('pending_payment');
    expect(await financial(m.id)).toEqual({ events: 0, requests: 0 });

    const pay = await asMember(m.clerk, 'post', `/me/purchases/${lineId}/pay`);
    expect(pay.status).toBe(200);
    expect(typeof pay.body.checkoutUrl).toBe('string');
    expect((await asMember(m.clerk, 'post', `/me/purchases/${lineId}/pay`)).status).toBe(200);
    expect(await financial(m.id)).toEqual({ events: 1, requests: 1 });
    const ev = await one('SELECT amount FROM billing_events WHERE gym_id = ? AND member_id = ?', [gymId, m.id]);
    expect(Number(ev.amount)).toBeCloseTo(20, 2);
  });
});
