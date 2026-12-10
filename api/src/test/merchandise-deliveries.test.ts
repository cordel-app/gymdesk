// #4206 stage 1 — a paid Merchandise purchase tracks its delivery: Pending once paid, Deliver
// (complete / partial) and Close Delivery append to its Delivery History, Cancel closes an open
// delivery after confirmation, and Home lists what is still awaiting delivery.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const staff = (method: 'post' | 'get', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, `Merch Member ${uniq()}`, `merch-${uniq()}@t.com`]);
  return insertId;
}

async function product(type: string, amount = '10.00'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, ?, 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `${type}-${uniq()}`, type, amount]);
  return insertId;
}

/** A staff purchase of `quantity` units, paid in cash at the desk (the real path to `active`). */
async function paidPurchase(memberId: number, productId: number, quantity: number): Promise<number> {
  const draft = await staff('post', `/members/${memberId}/product-purchases`).send({ product_id: productId, draft: true, quantity });
  expect(draft.status).toBe(201);
  const paid = await staff('post', `/members/${memberId}/product-purchases/checkout`).send({ method: 'cash' });
  expect(paid.status).toBe(201);
  expect(paid.body.outcome).toBe('paid');
  return Number(draft.body.purchaseId);
}

const deliver = (memberId: number, id: number, body: Record<string, unknown>) =>
  staff('post', `/members/${memberId}/product-purchases/${id}/deliveries`).send(body);

const listOf = async (memberId: number) => (await staff('get', `/members/${memberId}/products`)).body;

beforeAll(async () => {
  gymId = await createTestGym('Merchandise Delivery Gym');
  otherGymId = await createTestGym('Merchandise Delivery Other Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('a paid Merchandise purchase (#4206)', () => {
  it('starts Pending with nothing delivered, lists as current and on Home', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 3);
    const history = await staff('get', `/members/${m}/product-purchases/${id}/deliveries`);
    expect(history.status).toBe(200);
    expect(history.body).toMatchObject({
      delivery_status: 'pending', purchased_quantity: 3, delivered_quantity: 0, remaining_quantity: 3, entries: [],
    });
    const list = await listOf(m);
    expect(list.items.find((i: any) => i.id === id)).toMatchObject({ delivery_status: 'pending', delivered_quantity: 0, remaining_quantity: 3 });
    const home = await staff('get', '/dashboard/home');
    expect(home.status).toBe(200);
    expect(home.body.merchandise_deliveries.find((r: any) => r.purchase_id === id))
      .toMatchObject({ member_id: m, delivered_quantity: 0, purchased_quantity: 3 });
  });

  it('gives no delivery to a non-Merchandise purchase or an unpaid one', async () => {
    const m = await member();
    const other = await paidPurchase(m, await product('other'), 1);
    expect((await listOf(m)).items.find((i: any) => i.id === other).delivery_status).toBeUndefined();
    expect((await staff('get', `/members/${m}/product-purchases/${other}/deliveries`)).status).toBe(404);
    expect((await deliver(m, other, { mode: 'complete', expected_delivered_quantity: 0 })).body.code).toBe('not_deliverable');

    const draft = await staff('post', `/members/${m}/product-purchases`).send({ product_id: await product('merchandise'), draft: true });
    const home = await staff('get', '/dashboard/home');
    expect(home.body.merchandise_deliveries.some((r: any) => r.purchase_id === Number(draft.body.purchaseId))).toBe(false);
  });

  it('records partial deliveries, refuses invalid or stale ones, and completes the rest', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 5);

    for (const bad of [0, -1, 2.5, '2']) {
      const res = await deliver(m, id, { mode: 'partial', quantity: bad, expected_delivered_quantity: 0 });
      expect(res.status).toBe(400);
    }
    expect((await deliver(m, id, { mode: 'partial', quantity: 6, expected_delivered_quantity: 0 })).body.code)
      .toBe('quantity_exceeds_remaining');

    const first = await deliver(m, id, { mode: 'partial', quantity: 2, expected_delivered_quantity: 0 });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ delivery_status: 'partially_delivered', delivered_quantity: 2, remaining_quantity: 3 });

    // The same submission again (the modal still showing 0 delivered) records nothing.
    const repeat = await deliver(m, id, { mode: 'partial', quantity: 2, expected_delivered_quantity: 0 });
    expect(repeat.status).toBe(409);
    expect(repeat.body.code).toBe('delivery_changed');

    const rest = await deliver(m, id, { mode: 'complete', expected_delivered_quantity: 2 });
    expect(rest.body).toMatchObject({ delivery_status: 'completed', delivered_quantity: 5, remaining_quantity: 0 });
    expect((await deliver(m, id, { mode: 'complete', expected_delivered_quantity: 5 })).body.code).toBe('delivery_completed');

    const history = await staff('get', `/members/${m}/product-purchases/${id}/deliveries`);
    expect(history.body.entries.map((e: any) => [e.entry_type, e.quantity])).toEqual([['delivery', 2], ['delivery', 3]]);
    expect(history.body.entries[0].created_by).toBeTruthy();

    const list = await listOf(m);
    expect(list.items.some((i: any) => i.id === id)).toBe(false);
    expect(list.past_items.find((i: any) => i.id === id).delivery_status).toBe('completed');
    const home = await staff('get', '/dashboard/home');
    expect(home.body.merchandise_deliveries.some((r: any) => r.purchase_id === id)).toBe(false);
  });

  it('serialises two concurrent identical deliveries so only one is recorded', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 4);
    const results = await Promise.all([1, 2].map(() => deliver(m, id, { mode: 'partial', quantity: 1, expected_delivered_quantity: 0 })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const history = await staff('get', `/members/${m}/product-purchases/${id}/deliveries`);
    expect(history.body.delivered_quantity).toBe(1);
  });

  it('closes a partially delivered purchase with its undelivered units, leaving payment alone', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 4);
    await deliver(m, id, { mode: 'partial', quantity: 1, expected_delivered_quantity: 0 });
    const before = (await listOf(m)).items.find((i: any) => i.id === id);

    const closed = await staff('post', `/members/${m}/product-purchases/${id}/delivery/close`).send({ expected_delivered_quantity: 1 });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ delivery_status: 'closed', delivered_quantity: 1, remaining_quantity: 3 });

    const history = await staff('get', `/members/${m}/product-purchases/${id}/deliveries`);
    expect(history.body.entries.map((e: any) => [e.entry_type, e.quantity, e.undelivered_quantity]))
      .toEqual([['delivery', 1, null], ['closure', null, 3]]);
    const after = (await listOf(m)).past_items.find((i: any) => i.id === id);
    expect(after).toMatchObject({ status: 'active', payment_status: before.payment_status, delivery_status: 'closed' });
    expect(after.delivery_ended_at).toBeTruthy();

    expect((await deliver(m, id, { mode: 'complete', expected_delivered_quantity: 1 })).body.code).toBe('delivery_not_open');
    expect((await staff('post', `/members/${m}/product-purchases/${id}/delivery/close`).send({ expected_delivered_quantity: 1 })).status).toBe(409);
  });

  it('cancels a paid purchase awaiting delivery only on confirmation, closing the delivery', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 2);

    const ask = await staff('post', `/members/${m}/product-purchases/${id}/cancel`).send({});
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({ code: 'delivery_close_confirmation_required', remaining_quantity: 2 });
    expect((await listOf(m)).items.find((i: any) => i.id === id)).toMatchObject({ cancelled_on: null, delivery_status: 'pending' });

    const ok = await staff('post', `/members/${m}/product-purchases/${id}/cancel`).send({ confirm_close_delivery: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ delivery_status: 'closed' });
    expect(ok.body.cancelled_on).toBeTruthy();
    const past = (await listOf(m)).past_items.find((i: any) => i.id === id);
    expect(past).toMatchObject({ status: 'active', delivery_status: 'closed', delivered_quantity: 0, remaining_quantity: 2 });
  });

  it('keeps another gym and an unauthenticated caller out', async () => {
    const m = await member();
    const id = await paidPurchase(m, await product('merchandise'), 1);
    await createTestMembership(otherGymId, 'admin');
    const foreign = await staff('post', `/members/${m}/product-purchases/${id}/deliveries`, otherGymId)
      .send({ mode: 'complete', expected_delivered_quantity: 0 });
    expect(foreign.status).toBe(404);
    const foreignHome = await staff('get', '/dashboard/home', otherGymId);
    expect(foreignHome.body.merchandise_deliveries.some((r: any) => r.purchase_id === id)).toBe(false);
    expect((await request.post(`/members/${m}/product-purchases/${id}/deliveries`).set('x-gym-id', gymId)).status).toBe(401);
  });
});
