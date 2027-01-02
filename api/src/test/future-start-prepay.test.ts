// #4696 — an item that starts in the future is not charged by today's Initial Payment: it is listed at
// €0.00 and billed on its own date, unless staff Pre-pay it. A collected prepayment is recorded on the
// first scheduled Billing Event, which never charges it again. Integration against real MySQL; only
// the provider's `createPaymentRequest` is stubbed.

import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => ({
          providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
        }),
      });
    },
  };
});

import { cleanupTestGyms, createTestGym, createTestMembership, fillWindowFromTomorrow, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';
import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { materialiseScheduledEvents } from '../api/product-set-configuration';

const SECRET = 'test-4696-webhook';
let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const monthStart = (n: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 10);
};
/** On the monthly calendar, so the first charge is one whole period. */
const START = monthStart(1);
const NEXT = monthStart(2);

const staff = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const post = (path: string, body: unknown = {}, gym = gymId) => staff(request.post(path), gym).send(body as any);
const get = (path: string) => staff(request.get(path));

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Future Member', `future-${uniq()}@test.com`]);
  return insertId;
}

async function product(amount: string, frequency = 'month'): Promise<{ id: number; name: string }> {
  const name = `Extra ${uniq()}`;
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'service', ?, 'active', 'public', 0, 'EUR', ?, 'inclusive')`, [gymId, name, frequency, amount]);
  return { id: insertId, name };
}

async function plan(price: number, included?: { id: number }): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, '2025-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  if (included) {
    await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, action, value)
       VALUES (?, ?, ?, 1, 'no_benefit', NULL)`, [gymId, insertId, included.id]);
  }
  return insertId;
}

/** A cart with a 40 € monthly plan starting on `startsAt`. */
async function cart(startsAt = START, opts: { included?: { id: number } } = {}) {
  const m = await member();
  const res = await post('/product-sets', { member_id: m, membership_plan_id: await plan(40, opts.included), starts_at: startsAt });
  expect(res.status).toBe(201);
  return { m, setId: Number(res.body.id) };
}

const review = async (setId: number) => {
  const r = await get(`/product-sets/${setId}/review`);
  expect(r.status).toBe(200);
  return r.body;
};
const feeOf = (body: any) => body.initial_payment.lines.find((l: any) => l.kind === 'membership_fee');
const named = (body: any, name: string) => body.initial_payment.lines.find((l: any) => l.name === name);
const choose = (setId: number, action: string, key: string, gym = gymId) =>
  post(`/product-sets/${setId}/initial-payment/${action}`, { line_key: key }, gym);

async function webhook(paymentRequestId: number, type: 'charge.succeeded' | 'charge.failed') {
  const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE id = ?', [paymentRequestId]);
  const id = crypto.randomBytes(12).toString('hex');
  const raw = JSON.stringify({
    id: `evt_${id}`, type, objectId: id, objectType: 'charge',
    object: { id, orderId: rows[0].provider_order, status: type === 'charge.succeeded' ? 'SUCCEEDED' : 'FAILED' },
  });
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  const res = await request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
  expect(res.status).toBe(200);
}

const scheduled = async (setId: number) => (await db.query<any>(
  `SELECT id, DATE_FORMAT(billing_date, '%Y-%m-%d') AS date, amount, status FROM billing_events
    WHERE product_set_id = ? AND event_type = 'charge_created' ORDER BY billing_date, id`, [setId])).rows
  .map((e: any) => ({ id: Number(e.id), date: e.date, amount: Number(e.amount), status: e.status }));
const initialEvent = async (setId: number) => (await db.query<any>(
  `SELECT id, amount, DATE_FORMAT(billing_date, '%Y-%m-%d') AS date FROM billing_events
    WHERE product_set_id = ? AND event_type = 'payment_recorded'`, [setId])).rows;
const startOf = async (setId: number) => (await db.query<any>(
  `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d') AS d FROM product_sets WHERE id = ?`, [setId])).rows[0].d;
const detail = async (eventId: number) => {
  const r = await get(`/payments/billing-events/${eventId}`);
  expect(r.status).toBe(200);
  return r.body;
};

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('Future Start Gym');
  otherGymId = await createTestGym('Future Start Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a plan that starts in the future, by default', () => {
  it('owes nothing today, keeps its date and stays scheduled for it', async () => {
    const { setId } = await cart();
    const r = await review(setId);
    expect(r.amount_due).toBe(0);
    expect(feeOf(r)).toMatchObject({
      amount: 0, effective_date: START, scheduled_amount: 40, prepaid: false, prepayable: true, waived: false, waivable: true,
    });
    // The real Base Price beside the €0.00, in the line only: the totals are what is charged now.
    expect(feeOf(r)).toMatchObject({ base_price: 40, discount: 0 });
    expect(r.initial_payment).toMatchObject({ total_before_discounts: 0, discount_total: 0, total: 0 });
    expect((await post(`/product-sets/${setId}/save-and-pay`)).body.error).toBe('nothing_to_pay');
    expect((await post(`/product-sets/${setId}/activate`)).status).toBe(200);

    expect(await startOf(setId)).toBe(START);
    expect(await initialEvent(setId)).toHaveLength(0);
    expect(await scheduled(setId)).toMatchObject([
      { date: START, amount: 40, status: 'scheduled' }, { date: NEXT, amount: 40, status: 'scheduled' }]);
  });

  it('is still charged today when it starts today', async () => {
    const { setId } = await cart(TODAY);
    const r = await review(setId);
    expect(r.amount_due).toBeGreaterThan(0);
    expect(feeOf(r)).toMatchObject({ effective_date: null, prepaid: false, prepayable: false, waivable: true });
    expect((await choose(setId, 'prepay', feeOf(r).line_key)).body.error).toBe('not_future');
  });

  it('charges only the item due today when the cart holds both', async () => {
    const { m, setId } = await cart();
    const once = await product('25.00', 'once');
    const buy = await post(`/members/${m}/product-purchases`, { product_id: once.id, draft: true });
    expect(buy.status).toBe(201);
    const r = await review(setId);
    expect(r.amount_due).toBe(25);

    const paid = await post(`/product-sets/${setId}/pay`, { method: 'cash' });
    expect(paid.status).toBe(201);
    expect(await initialEvent(setId)).toMatchObject([{ amount: '25.00', date: TODAY }]);
    expect((await scheduled(setId))[0]).toMatchObject({ date: START, amount: 40, status: 'scheduled' });
  });
});

describe('a recurring Product with its own future start', () => {
  it('is listed at zero with its own date beside a plan due today, and Pre-pay collects it alone', async () => {
    const { setId } = await cart(TODAY);
    const extra = await product('30.00');
    const added = await post(`/product-sets/${setId}/services`, { product_id: extra.id, starts_at: START });
    expect(added.status).toBeLessThan(300);
    const before = await review(setId);
    expect(named(before, extra.name)).toMatchObject({
      amount: 0, base_price: 30, effective_date: START, scheduled_amount: 30, prepayable: true });

    expect((await choose(setId, 'prepay', named(before, extra.name).line_key)).status).toBe(200);
    const after = await review(setId);
    expect(after.amount_due).toBeCloseTo(before.amount_due + 30, 2);
    expect((await post(`/product-sets/${setId}/pay`, { method: 'cash' })).status).toBe(201);

    // The plan's next period falls on the same date and is still charged; the Product's is not.
    await fillWindowFromTomorrow(gymId, setId);
    const [first, second] = await scheduled(setId);
    expect(first).toMatchObject({ date: START, amount: 40, status: 'scheduled' });
    expect(second).toMatchObject({ date: NEXT, amount: 70 });
    const line = (await detail(first.id)).lines.find((l: any) => l.item_name === extra.name);
    expect(line).toMatchObject({ amount: '0.00', prepaid_amount: '30.00' });
  });
});

describe('Pre-pay', () => {
  it('includes only its own line, is undone, and never combines with Waive', async () => {
    const included = await product('15.00');
    const { setId } = await cart(START, { included });
    const before = await review(setId);
    const fee = feeOf(before).line_key;
    const extra = named(before, included.name).line_key;

    expect((await choose(setId, 'prepay', fee)).status).toBe(200);
    const prepaid = await review(setId);
    expect(prepaid.amount_due).toBe(40);
    expect(feeOf(prepaid)).toMatchObject({ amount: 40, prepaid: true, prepayable: false, waivable: false });
    expect(named(prepaid, included.name)).toMatchObject({ amount: 0, prepaid: false });
    expect((await choose(setId, 'waive', fee)).body.error).toBe('already_prepaid');
    expect((await choose(setId, 'prepay', fee)).body.error).toBe('already_prepaid');

    expect((await choose(setId, 'waive', extra)).status).toBe(200);
    expect((await choose(setId, 'prepay', extra)).body.error).toBe('already_waived');
    expect((await choose(setId, 'revert-waive', extra)).status).toBe(200);

    expect((await choose(setId, 'revert-prepay', fee)).status).toBe(200);
    expect(await review(setId)).toEqual(before);
    expect((await choose(setId, 'revert-prepay', fee)).body.error).toBe('not_prepaid');
  });

  it('refuses an unauthenticated call, a role that may not write payments, another gym and an unknown line', async () => {
    const { setId } = await cart();
    const key = feeOf(await review(setId)).line_key;
    expect((await request.post(`/product-sets/${setId}/initial-payment/prepay`).send({ line_key: key })).status).toBe(401);
    expect((await choose(setId, 'prepay', key, otherGymId)).status).toBe(404);
    expect((await choose(setId, 'prepay', 'fee:0:0#9')).status).toBe(404);
    const readerGym = await createTestGym('Future Start Reader Gym');
    await createTestMembership(readerGym, 'nutritionist');
    expect((await choose(setId, 'prepay', key, readerGym)).status).toBe(403);
  });

  it('the forecast counts the money once and keeps the date', async () => {
    const { setId } = await cart();
    const total = async () => {
      const r = await get(`/product-sets/${setId}/billing-event-simulation`);
      expect(r.status).toBe(200);
      return r.body.dates as any[];
    };
    const plain = await total();
    expect(plain.some((d) => d.kind === 'initial_payment')).toBe(false);
    expect(plain[0]).toMatchObject({ date: START, total: 40 });
    await choose(setId, 'prepay', feeOf(await review(setId)).line_key);
    const dates = await total();
    expect(dates[0]).toMatchObject({ date: TODAY, kind: 'initial_payment', total: 40 });
    expect(dates[1]).toMatchObject({ date: START, total: 0 });
    expect(dates[1].lines[0].prepaid_covered).toBe(true);
  });

  it('settles the first scheduled event with the collection date, charges it no more and moves no date', async () => {
    const { setId } = await cart();
    await choose(setId, 'prepay', feeOf(await review(setId)).line_key);
    const pay = await withMemberPay(await post(`/product-sets/${setId}/save-and-pay`));
    expect(pay.status).toBe(201);
    expect(Number(pay.body.amount)).toBe(40);
    expect(await scheduled(setId)).toHaveLength(0);
    await webhook(pay.body.payment_request_id, 'charge.succeeded');

    const [initial] = await initialEvent(setId);
    expect(initial).toMatchObject({ amount: '40.00', date: TODAY });
    expect(await startOf(setId)).toBe(START);
    const events = await scheduled(setId);
    // #4920: the pre-paid one is paid, so it does not stand for one of the window's two scheduled events.
    expect(events).toMatchObject([
      { date: START, amount: 0, status: 'paid' }, { date: NEXT, amount: 40, status: 'scheduled' }, { amount: 40, status: 'scheduled' },
    ]);
    const { rows: pr } = await db.query<any>('SELECT completed_at FROM payment_requests WHERE id = ?', [pay.body.payment_request_id]);
    const line = (await detail(events[0].id)).lines[0];
    expect(line).toMatchObject({ prepaid_amount: '40.00', prepaid_by_event_id: Number(initial.id), prepaid_at: new Date(pr[0].completed_at).toISOString() });
    expect((await detail(Number(initial.id))).lines[0]).toMatchObject({ covers_as: 'prepaid', covers_date: START });

    // The run of that day and a later window top-up add no charge for it.
    await executeDueScheduledEvents({ today: START, gymId });
    await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: setId, today: TODAY }));
    expect(await scheduled(setId)).toEqual(events);
    const { rows: attempts } = await db.query<any>('SELECT method, amount FROM payment_requests WHERE billing_event_id = ?', [events[0].id]);
    expect(attempts).toEqual([{ method: 'prepaid', amount: '0.00' }]);
  });

  it('a payment that fails prepays nothing', async () => {
    const { setId } = await cart();
    await choose(setId, 'prepay', feeOf(await review(setId)).line_key);
    const pay = await withMemberPay(await post(`/product-sets/${setId}/save-and-pay`));
    await webhook(pay.body.payment_request_id, 'charge.failed');
    expect(await scheduled(setId)).toHaveLength(0);
    const { rows } = await db.query<any>(
      `SELECT COUNT(*) AS n FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
        WHERE be.product_set_id = ? AND bl.prepaid_at IS NOT NULL`, [setId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('survives a later version of the Product Set', async () => {
    const included = await product('15.00');
    const { m, setId } = await cart(START, { included });
    await choose(setId, 'prepay', feeOf(await review(setId)).line_key);
    expect((await post(`/product-sets/${setId}/pay`, { method: 'cash' })).status).toBe(201);
    expect((await scheduled(setId))[0]).toMatchObject({ date: START, amount: 15 });

    const extra = await product('30.00');
    const buy = await post(`/members/${m}/product-purchases`, { product_id: extra.id });
    const nextId = Number(buy.body.product_set_id);
    expect(nextId).not.toBe(setId);
    const due = (await review(nextId)).amount_due;
    expect((await post(`/product-sets/${nextId}/${due > 0 ? 'pay' : 'activate'}`, { method: 'cash' })).status).toBeLessThan(300);
    const atStart = [...await scheduled(setId), ...await scheduled(nextId)].filter((e) => e.date === START);
    // The included Product and the new one: the fee's 40 € is not asked for again.
    expect(atStart.reduce((n, e) => n + e.amount, 0)).toBe(45);
  });
});

describe('the Base Price of a future line', () => {
  it('is the configured price in every state, for the fee, an included Product and an added one', async () => {
    const included = await product('15.00');
    const { setId } = await cart(START, { included });
    const extra = await product('20.00');
    expect((await post(`/product-sets/${setId}/services`, { product_id: extra.id, starts_at: START, quantity: 2 })).status).toBeLessThan(300);
    const prices = (r: any) => ({
      fee: feeOf(r).base_price, included: named(r, included.name).base_price, extra: named(r, extra.name).base_price });
    const expected = { fee: 40, included: 15, extra: 40 };

    const before = await review(setId);
    expect(before.amount_due).toBe(0);
    expect(prices(before)).toEqual(expected);
    expect(named(before, extra.name).base_price_breakdown).toMatchObject({ quantity: 2, unit_price: 20 });

    await choose(setId, 'prepay', feeOf(before).line_key);
    await choose(setId, 'waive', named(before, included.name).line_key);
    const after = await review(setId);
    expect(prices(after)).toEqual(expected);
    // The deferred Product is in neither total; the waived line keeps its price, as any waived line.
    expect(after.initial_payment).toMatchObject({ total: 40, total_before_discounts: 55, discount_total: 0 });
  });
});

describe('a refunded prepayment', () => {
  it('no longer counts when the obligation is generated again', async () => {
    const included = await product('15.00');
    const { setId } = await cart(START, { included });
    await choose(setId, 'prepay', feeOf(await review(setId)).line_key);
    const paid = await post(`/product-sets/${setId}/pay`, { method: 'cash' });
    const refund = await post(`/payments/billing-events/${paid.body.billing_event_id}/refund`, { kind: 'full' });
    expect(refund.status).toBe(201);
    // As a replacing version does: the unattempted event goes and its obligation is generated again.
    await db.query('DELETE FROM billing_events WHERE id = ?', [(await scheduled(setId))[0].id]);
    await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: setId, today: TODAY }));
    expect((await scheduled(setId))[0]).toMatchObject({ date: START, amount: 55 });
  });
});

describe('Waive on a future line', () => {
  it('gives the obligation up: nothing is collected and that date is not charged', async () => {
    const { setId } = await cart();
    await choose(setId, 'waive', feeOf(await review(setId)).line_key);
    expect(feeOf(await review(setId))).toMatchObject({ amount: 0, waived: true, prepayable: false });
    expect((await post(`/product-sets/${setId}/activate`)).status).toBe(200);
    expect((await scheduled(setId)).map((e) => e.date)).not.toContain(START);
    expect(await scheduled(setId)).toContainEqual(expect.objectContaining({ date: NEXT, amount: 40 }));
  });
});

describe('an initial payment collected after a deferred item fell due', () => {
  it('still leaves that item owed', async () => {
    const { m, setId } = await cart();
    const once = await product('25.00', 'once');
    await post(`/members/${m}/product-purchases`, { product_id: once.id, draft: true });
    const pay = await withMemberPay(await post(`/product-sets/${setId}/save-and-pay`));
    // The event was written ten days ago and the plan has started since.
    const start = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    await db.query('UPDATE billing_events SET created_at = DATE_SUB(created_at, INTERVAL 10 DAY) WHERE id = ?', [pay.body.billing_event_id]);
    await db.query('UPDATE product_sets SET starts_at = ? WHERE id = ?', [start, setId]);
    await db.query(`UPDATE plan_snapshots SET starts_at = ? WHERE id IN
      (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)`, [start, setId]);
    await webhook(pay.body.payment_request_id, 'charge.succeeded');
    expect((await scheduled(setId))[0]).toMatchObject({ date: start, status: 'scheduled' });
  });
});
