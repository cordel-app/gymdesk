// #4124 stage 2 — the saved payment method on the two cart Pay routes: the member's Save & Pay of
// their Draft Product Set and the checkout of standalone one-time Products. Integration against
// the real stack; only the provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';

let confirmAnswer: { status: string; redirectUrl?: string } = { status: 'SUCCEEDED' };
const confirmCalls: Array<{ providerRef: string; paymentToken: string }> = [];
const providerState = new Map<string, string>();

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => ({
      createPaymentRequest: async (p: { orderId: string }) => {
        providerState.set(`monei-${p.orderId}`, 'PENDING');
        return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
      },
      confirmWithSavedMethod: async (p: { providerRef: string; paymentToken: string }) => {
        confirmCalls.push(p);
        providerState.set(p.providerRef, confirmAnswer.status);
        return { providerStatus: confirmAnswer.status, redirectUrl: confirmAnswer.redirectUrl ?? null, errorCode: null, errorMessage: null };
      },
      getPaymentStatus: async (providerRef: string) => {
        const providerStatus = providerState.get(providerRef) ?? 'PENDING';
        return {
          orderId: providerRef.replace(/^monei-/, ''), providerRef, providerStatus,
          status: providerStatus === 'SUCCEEDED' ? 'completed' : providerStatus === 'FAILED' ? 'failed' : 'pending',
          paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null,
        };
      },
      executeRecurring: vi.fn(),
    }),
  };
});

import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';

const TOKEN = 'tok_secret_4124_cart';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const as = (clerk: string, method: 'get' | 'post', path: string) => {
  vi.mocked(verifyToken).mockResolvedValue({ sub: clerk } as any);
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
};

async function member(opts: { card?: boolean } = {}): Promise<{ clerk: string; id: number }> {
  const clerk = `smc-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Cart Payer', `${clerk}@t.com`, clerk]);
  if (opts.card !== false) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand)
       VALUES (?, ?, 'monei', ?, 'seq_cart', '1111', 'mastercard')`, [gymId, insertId, TOKEN]);
  }
  return { clerk, id: Number(insertId) };
}

async function product(amount: string, frequency: 'month' | 'once'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', ?, 'active', 'public', 'EUR', ?, 'inclusive')`, [gymId, `SMC-${uniq()}`, frequency, amount]);
  return insertId;
}

/** The member's own Draft Product Set holding one recurring Product. */
async function draftWith(m: { clerk: string }, amount: string): Promise<{ id: number; due: number }> {
  const draft = (await as(m.clerk, 'post', '/me/product-sets/draft')).body;
  const add = await as(m.clerk, 'post', `/me/product-sets/${draft.id}/services`).send({ product_id: await product(amount, 'month') });
  expect(add.status).toBe(200);
  const due = (await as(m.clerk, 'get', `/me/product-sets/${draft.id}/review`)).body.amount_due;
  return { id: Number(draft.id), due };
}

const setStatus = async (id: number) =>
  (await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [id])).rows[0]?.status;
const setRequests = async (setId: number) =>
  (await db.query<any>(
    `SELECT pr.id, pr.status, pr.amount, pr.provider_ref, pr.billing_event_id FROM payment_requests pr
       JOIN billing_events be ON be.id = pr.billing_event_id WHERE be.product_set_id = ? ORDER BY pr.id`, [setId])).rows;
const setEvents = async (setId: number) =>
  (await db.query<any>('SELECT id, status, amount FROM billing_events WHERE product_set_id = ? ORDER BY id', [setId])).rows;
const memberEvents = async (memberId: number) =>
  (await db.query<any>('SELECT id, status, amount FROM billing_events WHERE gym_id = ? AND member_id = ? ORDER BY id', [gymId, memberId])).rows;
const memberRequests = async (memberId: number) =>
  (await db.query<any>('SELECT id, status, provider_ref FROM payment_requests WHERE gym_id = ? AND member_id = ? ORDER BY id', [gymId, memberId])).rows;
const lineStatus = async (id: number) =>
  (await db.query<any>(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [id])).rows[0]?.status ?? null;

beforeAll(async () => {
  gymId = await createTestGym('Saved Method Cart Gym');
});
beforeEach(() => {
  confirmAnswer = { status: 'SUCCEEDED' };
  confirmCalls.length = 0;
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe("Save & Pay of the member's Draft with the saved method (#4124 stage 2)", () => {
  it('pays the initial event with the saved token and activates the Product Set', async () => {
    const m = await member();
    const d = await draftWith(m, '10.00');
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`)
      .send({ expected_amount: d.due, payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'paid' });
    expect(await setStatus(d.id)).toBe('active');
    const events = await setEvents(d.id);
    const initial = events.filter((e: any) => Number(e.amount) === d.due && e.status === 'paid');
    expect(initial).toHaveLength(1);
    const reqs = await setRequests(d.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0].status).toBe('completed');
    expect(Number(reqs[0].amount)).toBe(d.due);
    expect(confirmCalls).toEqual([{ providerRef: reqs[0].provider_ref, paymentToken: TOKEN }]);
  });

  it('still refuses a stale total before anything is charged', async () => {
    const m = await member();
    const d = await draftWith(m, '10.00');
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`)
      .send({ expected_amount: d.due + 1, payment_choice: 'saved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('amount_changed');
    expect(confirmCalls).toHaveLength(0);
    expect(await setStatus(d.id)).toBe('in_cart');
    expect(await setEvents(d.id)).toHaveLength(0);
  });

  it('a rejected card leaves the set awaiting payment, payable through the hosted checkout on the same event', async () => {
    const m = await member();
    const d = await draftWith(m, '12.00');
    confirmAnswer = { status: 'FAILED' };
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`)
      .send({ expected_amount: d.due, payment_choice: 'saved' });
    expect(res.body).toEqual({ outcome: 'failed' });
    expect(await setStatus(d.id)).toBe('pending_payment');

    const hosted = await as(m.clerk, 'post', '/me/payment-requests');
    expect(hosted.status).toBe(201);
    expect(hosted.body.checkoutUrl).toContain('token=');
    const reqs = await setRequests(d.id);
    expect(reqs.map((r: any) => r.status)).toEqual(['failed', 'pending']);
    expect(new Set(reqs.map((r: any) => r.billing_event_id)).size).toBe(1);
  });

  it('hands back the challenge and leaves the set awaiting payment', async () => {
    const m = await member();
    const d = await draftWith(m, '20.00');
    confirmAnswer = { status: 'PENDING', redirectUrl: 'https://secure.monei.test/3ds/y' };
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`)
      .send({ expected_amount: d.due, payment_choice: 'saved' });
    expect(res.body).toEqual({ outcome: 'authentication_required', redirectUrl: 'https://secure.monei.test/3ds/y' });
    expect(await setStatus(d.id)).toBe('pending_payment');
    expect((await setRequests(d.id))[0].status).toBe('pending');
  });

  it('refuses the saved choice with no stored method and leaves the Draft in the cart', async () => {
    const m = await member({ card: false });
    const d = await draftWith(m, '10.00');
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`)
      .send({ expected_amount: d.due, payment_choice: 'saved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('saved_method_unavailable');
    expect(await setStatus(d.id)).toBe('in_cart');
  });

  it('without a choice Save & Pay answers the hosted checkout as before', async () => {
    const m = await member();
    const d = await draftWith(m, '10.00');
    const res = await as(m.clerk, 'post', `/me/product-sets/${d.id}/save-and-pay`).send({ expected_amount: d.due });
    expect(res.status).toBe(201);
    expect(res.body.checkout_url).toContain('token=');
    expect(confirmCalls).toHaveLength(0);
  });
});

describe('Checkout of standalone cart purchases with the saved method (#4124 stage 2)', () => {
  async function cartOf(m: { clerk: string }, amounts: string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const amount of amounts) {
      const res = await as(m.clerk, 'post', '/me/cart/purchases').send({ product_id: await product(amount, 'once') });
      expect(res.status).toBeLessThan(300);
      ids.push(Number(res.body.purchase_id ?? res.body.purchaseId ?? res.body.id));
    }
    return ids;
  }

  it('pays every purchase with one saved-card payment', async () => {
    const m = await member();
    const ids = await cartOf(m, ['6.00', '4.00']);
    const res = await as(m.clerk, 'post', '/me/cart/checkout').send({ expected_amount: 10, payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'paid' });
    const events = await memberEvents(m.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: 'paid', amount: '10.00' });
    const reqs = await memberRequests(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0].status).toBe('completed');
    expect(confirmCalls).toEqual([{ providerRef: reqs[0].provider_ref, paymentToken: TOKEN }]);
    for (const id of ids) expect(await lineStatus(id)).toBe('active');
  });

  it('refuses the saved choice with no stored method and leaves the cart as it was', async () => {
    const m = await member({ card: false });
    const ids = await cartOf(m, ['6.00']);
    const res = await as(m.clerk, 'post', '/me/cart/checkout').send({ payment_choice: 'saved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('saved_method_unavailable');
    expect(await lineStatus(ids[0])).toBe('in_cart');
    expect(await memberEvents(m.id)).toHaveLength(0);
  });
});
