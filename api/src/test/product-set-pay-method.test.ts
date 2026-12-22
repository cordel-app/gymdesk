// #1664 — Save & Pay with a payment method chosen in the confirmation modal.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

let providerBehaviour: 'succeed' | 'fail' | 'throw' | 'http' = 'succeed';
let providerCalls = 0;
let lastToken: string | null = null;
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
        executeRecurring: async (p: { paymentToken: string; sequenceId: string }) => {
          providerCalls += 1;
          lastToken = p.paymentToken;
          if (providerBehaviour === 'throw') throw new Error('timeout');
          if (providerBehaviour === 'http') {
            throw new Error(`Monei API error 502: {"message":"upstream failed","paymentToken":"${p.paymentToken}","sequence":"${p.sequenceId}","card":"4242 4242 4242 4242"}`);
          }
          return providerBehaviour === 'succeed'
            ? { success: true, providerRef: 'ref-1', providerStatus: 'SUCCEEDED' }
            : { success: false, providerStatus: 'FAILED', errorCode: 'E1', errorMessage: 'declined' };
        },
      });
    },
  };
});

import { withMemberPay } from './memberPay';
import { encryptStoredCardOf, makeStoredCardUnreadable, withPaymentTokensKey } from './paymentTokenFixture';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER, proratedToNextFirst } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function member(withToken = false): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Pay Member', `pm-${uniq()}@test.com`]);
  if (withToken) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_brand, card_last4)
       VALUES (?, ?, 'monei', 'tok', 'seq', 'visa', '4242')`, [gymId, insertId]);
  }
  return insertId;
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit) VALUES (?, ?, 'active', 'public', '1')`,
    [gymId, `PM-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}
async function draft(memberId: number): Promise<number> {
  const res = await auth(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: await plan(30), starts_at: TODAY });
  expect(res.status).toBe(201);
  return res.body.id;
}
const statusOf = async (id: number) => (await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [id])).rows[0].status;

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-webhook-secret';
  gymId = await createTestGym('Pay Method Gym');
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

describe('POST /product-sets/:id/pay (#1664)', () => {
  it('review lists the active catalogue methods, the tax split, and keeps the Draft a Draft', async () => {
    const id = await draft(await member());
    const res = await auth(request.get(`/product-sets/${id}/review`));
    expect(res.status).toBe(200);
    const codes = res.body.payment_methods.map((m: any) => m.code);
    expect(codes).toEqual(expect.arrayContaining(['cash', 'card', 'monei', 'members_app']));
    expect(codes).not.toContain('google_pay'); // inactive in the catalogue
    expect(res.body.payment_methods.find((m: any) => m.code === 'monei')).toMatchObject({ available: false, reason: 'monei_token_missing' });
    expect(res.body.amount_due).toBe(proratedToNextFirst(30));
    expect(typeof res.body.net_total).toBe('number');
    expect(await statusOf(id)).toBe('in_cart');
  });

  it.each([['cash', 'cash'], ['card', 'card_terminal']])('%s is confirmed by staff: active, method kept, no provider call', async (code, method) => {
    providerCalls = 0;
    const id = await draft(await member());
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: code });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'active', outcome: 'paid', amount: proratedToNextFirst(30) });
    const { rows } = await db.query<any>('SELECT method, status FROM payment_requests WHERE billing_event_id = ?', [res.body.billing_event_id]);
    expect(rows).toEqual([{ method, status: 'completed' }]);
    expect(providerCalls).toBe(0);
    expect(await statusOf(id)).toBe('active');
    // A second submission cannot pay twice.
    const again = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: code });
    expect(again.status).toBe(409);
    const { rows: n } = await db.query<any>('SELECT COUNT(*) AS n FROM payment_requests WHERE billing_event_id = ?', [res.body.billing_event_id]);
    expect(Number(n[0].n)).toBe(1);
  });

  it('refuses a method with no flow and writes nothing', async () => {
    const id = await draft(await member());
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'google_pay' });
    expect(res.status).toBe(400);
    expect(await statusOf(id)).toBe('in_cart');
  });

  it('monei without a token is refused before any write or provider call', async () => {
    providerCalls = 0;
    const id = await draft(await member());
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('monei_token_missing');
    expect(providerCalls).toBe(0);
    expect(await statusOf(id)).toBe('in_cart');
  });

  it('monei with a token activates only when the provider settles', async () => {
    providerBehaviour = 'succeed';
    const id = await draft(await member(true));
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(await statusOf(id)).toBe('active');
  });

  it('a declined or unanswered monei charge never activates', async () => {
    providerBehaviour = 'fail';
    const a = await draft(await member(true));
    const failed = await auth(request.post(`/product-sets/${a}/pay`)).send({ method: 'monei' });
    expect(failed.status).toBe(202);
    expect(failed.body.outcome).toBe('failed');
    expect(await statusOf(a)).toBe('pending_payment');

    providerBehaviour = 'throw';
    const b = await draft(await member(true));
    const unknown = await auth(request.post(`/product-sets/${b}/pay`)).send({ method: 'monei' });
    expect(unknown.status).toBe(202);
    expect(unknown.body.outcome).toBe('unknown');
    expect(await statusOf(b)).toBe('pending_payment');
    const { rows } = await db.query<any>('SELECT status, provider_status FROM payment_requests WHERE billing_event_id = ?', [unknown.body.billing_event_id]);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: null });
    providerBehaviour = 'succeed';
  });

  // #4126 — a provider call that throws is recorded on the attempt, never as a provider status.
  it('a thrown provider call records its error under Reason and keeps the outcome unresolved', async () => {
    providerBehaviour = 'http';
    const memberId = await member(true);
    await db.query("UPDATE payment_methods SET payment_token = 'tok_live_secret_1234', sequence_id = 'seq_secret_5678' WHERE member_id = ?", [memberId]);
    const id = await draft(memberId);
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    providerBehaviour = 'succeed';
    expect(res.status).toBe(202);
    expect(res.body.outcome).toBe('unknown');
    expect(await statusOf(id)).toBe('pending_payment');
    const eventId = res.body.billing_event_id;
    const { rows } = await db.query<any>(
      'SELECT status, provider_status, failure_code, failure_message FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: null, failure_code: 'provider_http_502' });
    expect(rows[0].failure_message).toContain('upstream failed');
    // Neither the stored token, its sequence id nor a card number is written.
    expect(rows[0].failure_message).not.toMatch(/tok_live_secret_1234|seq_secret_5678|4242/);

    const txs = await auth(request.get(`/payments/billing-events/${eventId}/transactions`));
    expect(txs.status).toBe(200);
    const list = txs.body.items;
    expect(list[0]).toMatchObject({ status: 'pending', provider_status: null, response_code: 'provider_http_502' });
    const detail = await auth(request.get(`/payments/billing-events/${eventId}`));
    expect(detail.status).toBe(200);
    expect(detail.body.failure_reason).toContain('provider_http_502');
  });

  it('a timeout is recorded as unreachable; a definitive decline keeps the provider\'s own code', async () => {
    providerBehaviour = 'throw';
    const a = await draft(await member(true));
    const unknown = await auth(request.post(`/product-sets/${a}/pay`)).send({ method: 'monei' });
    const { rows: u } = await db.query<any>(
      'SELECT status, provider_status, failure_code, failure_message FROM payment_requests WHERE billing_event_id = ?', [unknown.body.billing_event_id]);
    expect(u[0]).toMatchObject({ status: 'pending', provider_status: null, failure_code: 'provider_unreachable', failure_message: 'timeout' });

    providerBehaviour = 'fail';
    const b = await draft(await member(true));
    const failed = await auth(request.post(`/product-sets/${b}/pay`)).send({ method: 'monei' });
    providerBehaviour = 'succeed';
    const { rows: f } = await db.query<any>(
      'SELECT status, provider_status, failure_code, failure_message FROM payment_requests WHERE billing_event_id = ?', [failed.body.billing_event_id]);
    expect(f[0]).toMatchObject({ status: 'failed', provider_status: 'FAILED', failure_code: 'E1', failure_message: 'declined' });
  });

  // #3609 / #4121 — Send to Members App only leaves the cart awaiting the member's decision.
  const eventsOfSet = async (id: number) =>
    (await db.query<any>('SELECT id, amount, attempt_count FROM billing_events WHERE product_set_id = ?', [id])).rows;
  const attemptsOfSet = async (id: number) =>
    (await db.query<any>(
      `SELECT pr.id, pr.amount, pr.attempt, pr.status FROM payment_requests pr
         JOIN billing_events be ON be.id = pr.billing_event_id WHERE be.product_set_id = ? ORDER BY pr.id`, [id])).rows;

  it('members_app makes the cart Pending Payment with no Billing Event, payment attempt or provider call', async () => {
    const id = await draft(await member());
    const before = checkoutCalls;
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'members_app' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'pending_payment', billing_event_id: null, payment_request_id: null, checkout_url: null });
    expect(checkoutCalls).toBe(before);
    expect(await statusOf(id)).toBe('pending_payment');
    expect(await eventsOfSet(id)).toHaveLength(0);
    const { rows: set } = await db.query<any>('SELECT payment_request_id FROM product_sets WHERE id = ?', [id]);
    expect(set[0].payment_request_id).toBeNull();

    // The member's Pay writes the initial event and its first attempt, at the figure Save & Pay showed.
    const paid = await withMemberPay(res);
    expect(checkoutCalls).toBe(before + 1);
    expect(paid.body.checkout_url).toContain('/checkout?token=');
    const events = await eventsOfSet(id);
    expect(events).toHaveLength(1);
    expect(Number(events[0].amount)).toBe(res.body.amount);
    const attempts = await attemptsOfSet(id);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ attempt: 1, status: 'pending' });
    expect(Number(attempts[0].amount)).toBe(res.body.amount);
  });

  it("a repeated Pay before the hosted page was opened reuses the event and its attempt", async () => {
    const id = await draft(await member());
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'members_app' });
    const first = await withMemberPay({ ...res, body: { ...res.body } } as any);
    const before = checkoutCalls;
    const second = await withMemberPay({ ...res, body: { ...res.body } } as any);
    expect(checkoutCalls).toBe(before);
    expect(second.body.payment_request_id).toBe(first.body.payment_request_id);
    expect(second.body.billing_event_id).toBe(first.body.billing_event_id);
    expect(await eventsOfSet(id)).toHaveLength(1);
    expect(await attemptsOfSet(id)).toHaveLength(1);

    // Once the page was opened (its token spent), a new Pay is a new attempt on the same event.
    await db.query('UPDATE payment_requests SET page_token = NULL WHERE id = ?', [first.body.payment_request_id]);
    const third = await withMemberPay({ ...res, body: { ...res.body } } as any);
    expect(third.body.billing_event_id).toBe(first.body.billing_event_id);
    expect(await eventsOfSet(id)).toHaveLength(1);
    expect((await attemptsOfSet(id)).map((a: any) => a.attempt)).toEqual([1, 2]);
  });

  it('two simultaneous Pays create one Billing Event', async () => {
    const id = await draft(await member());
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'members_app' });
    await Promise.all([
      withMemberPay({ ...res, body: { ...res.body } } as any),
      withMemberPay({ ...res, body: { ...res.body } } as any),
    ]);
    expect(await eventsOfSet(id)).toHaveLength(1);
  });

  it('a cart cancelled before the member clicked Pay leaves no Billing Event or payment attempt', async () => {
    const id = await draft(await member());
    const before = checkoutCalls;
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'members_app' });
    expect(res.status).toBe(201);
    const cancel = await auth(request.post(`/product-sets/${id}/cancel`)).send({});
    expect(cancel.status).toBe(200);
    expect(await statusOf(id)).toBe('cancelled');
    expect(checkoutCalls).toBe(before);
    expect(await eventsOfSet(id)).toHaveLength(0);
    const { rows: pr } = await db.query<any>('SELECT id FROM payment_requests WHERE gym_id = ? AND member_id = (SELECT owner_member_id FROM product_sets WHERE id = ?)', [gymId, id]);
    expect(pr).toHaveLength(0);
  });

  it('requires auth and is tenant scoped', async () => {
    const id = await draft(await member());
    expect((await request.post(`/product-sets/${id}/pay`).send({ method: 'cash' })).status).toBe(401);
    const other = await createTestGym('Pay Method Other');
    await createTestMembership(other, 'admin');
    const res = await request.post(`/product-sets/${id}/pay`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', other).send({ method: 'cash' });
    expect(res.status).toBe(404);
  });
});

describe('Save & Pay with an encrypted stored token (#4688)', () => {
  withPaymentTokensKey();

  it('sends MONEI the original token', async () => {
    providerBehaviour = 'succeed';
    const m = await member(true);
    await encryptStoredCardOf(m);
    const id = await draft(m);
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(lastToken).toBe('tok');
    expect(await statusOf(id)).toBe('active');
  });

  it('charges nothing and keeps the Draft when it cannot be decrypted', async () => {
    providerCalls = 0;
    const m = await member(true);
    await makeStoredCardUnreadable(m);
    const id = await draft(m);
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('payment_token_unreadable');
    expect(providerCalls).toBe(0);
    expect(await statusOf(id)).toBe('in_cart');
  });
});
