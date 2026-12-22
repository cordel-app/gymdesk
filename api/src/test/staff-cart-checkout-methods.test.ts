// #3733 — every Admin checkout is one payment modal, so a standalone cart of one-time Products is
// offered and paid with the same methods as a Draft's Save & Pay: its Summary reports the same
// methods and reasons, and `POST /members/:id/product-purchases/checkout` honours the method chosen.
// Integration against the real stack; only the payment provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let recurring: 'succeed' | 'fail' | 'throw' | 'http400' | 'timeout' = 'succeed';
let checkoutCalls = 0;
const recurringCalls: Array<{ paymentToken: string; amount: number; description?: string }> = [];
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
        executeRecurring: async (p: { paymentToken: string; amount: number; description?: string }) => {
          recurringCalls.push(p);
          if (recurring === 'http400') {
            const { ProviderHttpError } = await import('../domain/providerCallError');
            throw new ProviderHttpError('Monei', 400,
              '{"status":"BadRequestError","statusCode":400,"message":"Invalid input: expected \\"recurring\\" at \\"body.sequence.type\\""}');
          }
          if (recurring === 'timeout') throw new Error('The operation was aborted due to timeout');
          if (recurring === 'throw') throw new Error(`Monei API error 503: {"token":"${p.paymentToken}"}`);
          return recurring === 'succeed'
            ? { success: true, providerRef: 'ref-3733', providerStatus: 'SUCCEEDED' }
            : { success: false, providerStatus: 'FAILED', errorCode: 'E1', errorMessage: 'declined' };
        },
      });
    },
  };
});

import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';
import { encryptStoredCardOf, makeStoredCardUnreadable, withPaymentTokensKey } from './paymentTokenFixture';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function member(withToken = false): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cart Pay Member', `cpm-${uniq()}@test.com`]);
  if (withToken) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_brand, card_last4)
       VALUES (?, ?, 'monei', ?, 'seq', 'visa', '4242')`, [gymId, insertId, `tok-${insertId}`]);
  }
  return insertId;
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `CP-${uniq()}`, amount]);
  return insertId;
}

/** A standalone cart (staff drafts no Product Set carries) of the given amounts. */
async function cart(memberId: number, amounts: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const amount of amounts) {
    const res = await staff('post', `/members/${memberId}/product-purchases`).send({ product_id: await product(amount), draft: true });
    expect(res.status).toBe(201);
    ids.push(Number(res.body.purchaseId));
  }
  return ids;
}

const purchaseStatus = async (id: number) =>
  (await db.query<any>(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [id])).rows[0]?.status ?? null;
const requestsOf = async (memberId: number) =>
  (await db.query<any>(
    `SELECT status, method, payment_method_code, page_token, completed_at, billing_event_id
       FROM payment_requests WHERE gym_id = ? AND member_id = ? ORDER BY id`, [gymId, memberId])).rows;
const eventsOf = async (memberId: number) =>
  (await db.query<any>('SELECT id, event_type, amount FROM billing_events WHERE gym_id = ? AND member_id = ?', [gymId, memberId])).rows;

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-webhook-secret';
  gymId = await createTestGym('Cart Pay Methods Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('GET /members/:id/product-purchases/cart-summary (#3733)', () => {
  it('reports the shared methods with their availability, each purchase as a change, and writes nothing', async () => {
    const m = await member();
    const ids = await cart(m, ['12.00', '8.00']);
    const res = await staff('get', `/members/${m}/product-purchases/cart-summary`);
    expect(res.status).toBe(200);
    expect(res.body.amount_due).toBe(20);
    expect(res.body.payment_required).toBe(true);
    expect(res.body.changes).toHaveLength(2);
    expect(res.body.changes.every((c: any) => c.kind === 'added' && c.line.quantity === 1)).toBe(true);
    const byCode = Object.fromEntries(res.body.payment_methods.map((pm: any) => [pm.code, pm]));
    expect(byCode.members_app).toMatchObject({ available: true, reason: null });
    expect(byCode.cash).toMatchObject({ available: true });
    expect(byCode.card).toMatchObject({ available: true });
    expect(byCode.monei).toMatchObject({ available: false, reason: 'monei_token_missing' });
    // Reading the modal (choosing nothing yet) writes no payment and moves no purchase.
    expect(await requestsOf(m)).toEqual([]);
    expect(await eventsOf(m)).toEqual([]);
    for (const id of ids) expect(await purchaseStatus(id)).toBe('in_cart');
  });

  it('a mixed cart (Draft + standalone purchase) is reviewed with the same methods', async () => {
    const m = await member(true);
    await cart(m, ['5.00']);
    const standalone = await staff('get', `/members/${m}/product-purchases/cart-summary`);
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit) VALUES (?, ?, 'active', 'public', '1')`,
      [gymId, `CPM-Plan-${uniq()}`]);
    await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, planId]);
    await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    const set = await staff('post', '/product-sets').send({ member_id: m, membership_plan_id: planId, starts_at: TODAY });
    expect(set.status).toBe(201);
    const review = await staff('get', `/product-sets/${set.body.id}/review`);
    expect(review.status).toBe(200);
    // The standalone purchase is part of the Draft's Initial Payment.
    expect(review.body.contracted_items.length).toBeGreaterThan(0);
    const pick = (b: any) => b.payment_methods.map((pm: any) => ({ code: pm.code, available: pm.available, reason: pm.reason }));
    expect(pick(review.body)).toEqual(pick(standalone.body));
    expect(pick(review.body).find((pm: any) => pm.code === 'monei').available).toBe(true);
  });
});

describe('POST /members/:id/product-purchases/checkout with a method (#3733)', () => {
  it('cash: one completed attempt, the purchases become the member\'s, no provider call', async () => {
    const m = await member();
    const ids = await cart(m, ['15.00', '5.00']);
    const before = checkoutCalls;
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ purchase_ids: ids, method: 'cash' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'paid', checkoutUrl: null, amount: 20 });
    expect(checkoutCalls).toBe(before);
    for (const id of ids) expect(await purchaseStatus(id)).toBe('active');
    const reqs = await requestsOf(m);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ status: 'completed', method: 'cash', payment_method_code: 'cash', page_token: null });
    expect(reqs[0].completed_at).not.toBeNull();
    const events = await eventsOf(m);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event_type: 'product_purchase', amount: '20.00' });
    // Nothing is paid twice.
    const again = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'cash' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('cart_empty');
  });

  it('#3845: a cart a Promotion took to zero is confirmed with no payment, never refused', async () => {
    const m = await member();
    // A 20 € Product a Promotion waives (#3082's waive grant), drafted into the cart with it.
    const productId = await product('20.00');
    const { insertId: promotionId } = await db.query(
      `INSERT INTO promotions
         (gym_id, name, starts_at, ends_at, lifecycle_status, applies_to, stackable,
          only_applicable_for_new_members, free_months, paid_months, bonus_months)
       VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 'product', 1, 0, 0, 6, 0)`,
      [gymId, `Free-${uniq()}`]);
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`)
       VALUES (?, ?, ?, 1, 'waive', NULL)`, [gymId, promotionId, productId]);
    const drafted = await staff('post', `/members/${m}/product-purchases`)
      .send({ product_id: productId, draft: true, promotion_ids: [promotionId] });
    expect(drafted.status).toBe(201);
    const ids = [Number(drafted.body.purchaseId)];
    const summary = await staff('get', `/members/${m}/product-purchases/cart-summary`);
    expect(summary.body).toMatchObject({ amount_due: 0, payment_required: false });
    const before = checkoutCalls;
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ purchase_ids: ids });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'completed', checkoutUrl: null, amount: 0 });
    expect(checkoutCalls).toBe(before);
    for (const id of ids) expect(await purchaseStatus(id)).toBe('active');
    // No payment of any kind, one €0.00 Billing Event carrying the line.
    expect(await requestsOf(m)).toEqual([]);
    const events = await eventsOf(m);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event_type: 'product_purchase', amount: '0.00' });
    const { rows: lines } = await db.query<any>('SELECT COUNT(*) AS n FROM billing_event_lines WHERE billing_event_id = ?', [events[0].id]);
    expect(Number(lines[0].n)).toBe(1);
    // Confirming again finds nothing in the cart.
    const again = await staff('post', `/members/${m}/product-purchases/checkout`).send({});
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('cart_empty');
  });

  it('#3845: the Members App checkout still refuses a zero total (it has no hosted page to open)', async () => {
    const { selectCartPurchases } = await import('../api/cart-checkout');
    const zero = [{ id: 1, amount: 0, currency: 'EUR' }] as any;
    expect(selectCartPurchases(zero, null)).toMatchObject({ ok: false, code: 'nothing_to_pay' });
    expect(selectCartPurchases(zero, null, { allowFree: true })).toMatchObject({ ok: true });
  });

  it('card: a completed card-terminal attempt', async () => {
    const m = await member();
    const [id] = await cart(m, ['9.50']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'card' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(await purchaseStatus(id)).toBe('active');
    expect((await requestsOf(m))[0]).toMatchObject({ status: 'completed', method: 'card_terminal', payment_method_code: 'card' });
  });

  it('members_app (named or absent) awaits the member and writes no Billing Event or payment (#4121)', async () => {
    const m = await member();
    const [id] = await cart(m, ['6.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'members_app' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('awaiting');
    expect(res.body.checkoutUrl).toBeNull();
    expect(res.body.billingEventId).toBeNull();
    expect(await purchaseStatus(id)).toBe('pending_payment');
    expect(await requestsOf(m)).toHaveLength(0);
    expect(await eventsOf(m)).toHaveLength(0);
  });

  it('monei: charges the stored token, completes the purchases on a settled charge', async () => {
    recurring = 'succeed';
    const m = await member(true);
    const [id] = await cart(m, ['25.00']);
    const n = recurringCalls.length;
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(recurringCalls.length).toBe(n + 1);
    expect(recurringCalls[n]).toMatchObject({ paymentToken: `tok-${m}`, amount: 2500 });
    // #3727: the description is the checkout's Billing Event name.
    const { rows: ev } = await db.query<any>('SELECT name FROM billing_events WHERE gym_id = ? AND member_id = ?', [gymId, m]);
    expect(recurringCalls[n].description).toBe(ev[0].name);
    expect(await purchaseStatus(id)).toBe('active');
    expect((await requestsOf(m))[0]).toMatchObject({ status: 'completed', method: 'provider', payment_method_code: 'monei' });
  });

  it('monei: a declined charge cancels the purchases', async () => {
    recurring = 'fail';
    const m = await member(true);
    const [id] = await cart(m, ['14.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('failed');
    expect(await purchaseStatus(id)).toBe('cancelled');
    expect((await requestsOf(m))[0]).toMatchObject({ status: 'failed' });
    recurring = 'succeed';
  });

  // #4126 — a thrown provider call is recorded on the attempt and decides nothing.
  it('monei: a thrown provider call records its error and leaves the purchases pending', async () => {
    recurring = 'throw';
    const m = await member(true);
    const [id] = await cart(m, ['11.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    recurring = 'succeed';
    expect(res.body.outcome).toBe('unknown');
    expect(await purchaseStatus(id)).toBe('pending_payment');
    const { rows } = await db.query<any>(
      'SELECT status, provider_status, failure_code, failure_message FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, m]);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: null, failure_code: 'provider_http_503' });
    expect(rows[0].failure_message).not.toContain(`tok-${m}`);
  });

  // #4140 — an explicit HTTP error stores the provider's own error status, shown as Error.
  it("monei: an HTTP 400 stores MONEI's error status, read back as error with its reason", async () => {
    recurring = 'http400';
    const m = await member(true);
    const [id] = await cart(m, ['12.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    recurring = 'succeed';
    expect(res.body.outcome).toBe('unknown');
    expect(await purchaseStatus(id)).toBe('pending_payment');
    const { rows } = await db.query<any>(
      'SELECT status, provider_status, failure_code, failure_message, billing_event_id FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, m]);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: 'BadRequestError', failure_code: 'provider_http_400' });
    expect(rows[0].failure_message).toContain('body.sequence.type');
    const tx = await staff('get', `/payments/billing-events/${rows[0].billing_event_id}/transactions`);
    expect(tx.status).toBe(200);
    expect(tx.body.items[0]).toMatchObject({ provider_status: 'BadRequestError', normalized_payment_status: 'error', response_code: 'provider_http_400' });
  });

  it('monei: a timeout with no answer stores no provider status and stays pending', async () => {
    recurring = 'timeout';
    const m = await member(true);
    await cart(m, ['13.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    recurring = 'succeed';
    expect(res.body.outcome).toBe('unknown');
    const { rows } = await db.query<any>(
      'SELECT status, provider_status, failure_code FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, m]);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: null, failure_code: 'provider_unreachable' });
  });

  it('monei without a stored token, an unsupported or an inactive method write nothing', async () => {
    const m = await member();
    const [id] = await cart(m, ['4.00']);
    const noToken = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    expect(noToken.status).toBe(409);
    expect(noToken.body.error).toBe('monei_token_missing');
    const unsupported = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'bitcoin' });
    expect(unsupported.status).toBe(400);
    expect(unsupported.body.error).toBe('unsupported_payment_method');
    const notString = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 7 });
    expect(notString.status).toBe(400);
    expect(await requestsOf(m)).toEqual([]);
    expect(await eventsOf(m)).toEqual([]);
    expect(await purchaseStatus(id)).toBe('in_cart');
  });
});

describe('a cart paid with an encrypted stored token (#4688)', () => {
  withPaymentTokensKey();

  it('sends MONEI the original token', async () => {
    const m = await member(true);
    await encryptStoredCardOf(m);
    const [id] = await cart(m, ['16.00']);
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(recurringCalls[recurringCalls.length - 1]).toMatchObject({ paymentToken: `tok-${m}`, amount: 1600 });
    expect(await purchaseStatus(id)).toBe('active');
  });

  it('charges and writes nothing when it cannot be decrypted', async () => {
    const m = await member(true);
    await makeStoredCardUnreadable(m);
    const [id] = await cart(m, ['17.00']);
    const calls = recurringCalls.length;
    const res = await staff('post', `/members/${m}/product-purchases/checkout`).send({ method: 'monei' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('payment_token_unreadable');
    expect(recurringCalls).toHaveLength(calls);
    expect(await requestsOf(m)).toEqual([]);
    expect(await eventsOf(m)).toEqual([]);
    expect(await purchaseStatus(id)).toBe('in_cart');
  });
});
