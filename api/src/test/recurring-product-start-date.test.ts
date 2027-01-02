// #4861 — staff choose a recurring Product's start date, past or future, and it bills like a
// Membership Plan's: a past date owes the prorated first stretch plus every period elapsed since; a
// future one owes nothing until then, when its prorated stretch is charged. Both then follow the
// Product's normal calendar. Only the provider's `createPaymentRequest` is stubbed.
import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => Object.assign(Object.create(mod.getPaymentProvider()), {
      createPaymentRequest: async (p: { orderId: string }) => ({
        providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
      }),
    }),
  };
});

import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';

const SECRET = 'test-4861-webhook';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const now = new Date();
const TODAY = iso(now);
/** Day `d` of the month `offset` months from this one. */
const monthDay = (offset: number, d: number) => iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, d)));
/** What a monthly price owes from day 15 of the month `offset` to its end, over that month's length. */
const stubFrom15 = (price: number, offset: number) => {
  const days = Number(monthDay(offset + 1, 0).slice(8, 10));
  return Math.round(price * (days - 14) / days * 100) / 100;
};
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const cents = (n: number) => Math.round(n * 100) / 100;

async function member(): Promise<number> {
  return (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Start Date Member', `sd-${uniq()}@test.com`])).insertId;
}
async function product(frequency: string, amount: number): Promise<number> {
  return (await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'service', ?, 'active', 'public', 0, 'EUR', ?, 'inclusive')`,
    [gymId, `Recurring ${uniq()}`, frequency, amount])).insertId;
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 0)`, [gymId, `Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
    VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
    VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}
const add = (m: number, body: object) => auth(request.post(`/members/${m}/product-purchases`)).send(body);
const review = async (setId: number) => {
  const r = await auth(request.get(`/product-sets/${setId}/review`));
  expect(r.status).toBe(200);
  return r.body;
};
async function payFor(setId: number): Promise<number> {
  const sp = await withMemberPay(await auth(request.post(`/product-sets/${setId}/save-and-pay`)).send({}));
  expect(sp.status).toBe(201);
  const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE id = ?', [sp.body.payment_request_id]);
  const id = crypto.randomBytes(12).toString('hex');
  const raw = JSON.stringify({
    id: `evt_${id}`, type: 'charge.succeeded', objectId: id, objectType: 'charge',
    object: { id, orderId: rows[0].provider_order, status: 'SUCCEEDED' },
  });
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  const hook = await request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
  expect(hook.status).toBe(200);
  expect((await auth(request.get(`/product-sets/${setId}`))).body.status).toBe('active');
  return Number(sp.body.amount);
}
/** Every obligation written for the Product, by the date of the period it bills. */
const billed = async (m: number, productId: number) => (await db.query<any>(
  `SELECT be.event_type, DATE_FORMAT(be.billing_date, '%Y-%m-%d') AS billing_date,
          DATE_FORMAT(bl.period_start, '%Y-%m-%d') AS period_start, bl.amount
     FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
    WHERE be.gym_id = ? AND be.member_id = ? AND bl.product_id = ? ORDER BY bl.period_start, bl.id`,
  [gymId, m, productId])).rows.map((r: any) => ({ ...r, amount: Number(r.amount) }));

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('Recurring start date gym');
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

describe('#4861 a start date in the past', () => {
  // From the 15th three months ago: the stub, the 1st of each month since, this month's included.
  const START = monthDay(-3, 15);
  const EXPECTED = cents(stubFrom15(30, -3) + 3 * 30);

  /** The elapsed periods were charged once each, and the next ones follow the normal calendar. */
  async function expectNormalCycle(m: number, productId: number) {
    const rows = await billed(m, productId);
    const paid = rows.filter((r: any) => r.event_type === 'payment_recorded');
    expect(paid.map((r: any) => r.period_start)).toEqual([START, monthDay(-2, 1), monthDay(-1, 1), monthDay(0, 1)]);
    const scheduled = rows.filter((r: any) => r.event_type === 'charge_created');
    expect(scheduled.length).toBeGreaterThan(0);
    expect(scheduled[0]).toMatchObject({ billing_date: monthDay(1, 1), amount: 30 });
    expect(new Set(rows.map((r: any) => r.period_start)).size).toBe(rows.length);
  }

  it('charges the prorated stretch and every period since, for a member with no plan', async () => {
    const m = await member();
    const p = await product('month', 30);
    const res = await add(m, { product_id: p, starts_at: START });
    expect(res.status).toBe(201);
    expect(Number((await review(res.body.product_set_id)).amount_due)).toBe(EXPECTED);
    const sim = await auth(request.get(`/product-sets/${res.body.product_set_id}/billing-event-simulation`));
    expect(Number(sim.body.dates.find((d: any) => d.kind === 'initial_payment').total)).toBe(EXPECTED);
    expect(sim.body.dates.filter((d: any) => d.kind === 'scheduled').every((d: any) => d.date > TODAY)).toBe(true);
    expect(await payFor(res.body.product_set_id)).toBe(EXPECTED);
    await expectNormalCycle(m, p);
  });

  it('charges the same beside a running plan, and nothing of the plan again', async () => {
    const m = await member();
    const created = await auth(request.post('/product-sets')).send({ member_id: m, membership_plan_id: await plan(40), starts_at: TODAY });
    await payFor(created.body.id);
    const p = await product('month', 30);
    const res = await add(m, { product_id: p, starts_at: START });
    expect(res.status).toBe(201);
    const r = await review(res.body.product_set_id);
    expect(Number(r.amount_due)).toBe(EXPECTED);
    expect(r.initial_payment.lines.some((l: any) => l.kind === 'membership_fee')).toBe(false);
    const sim = await auth(request.get(`/product-sets/${res.body.product_set_id}/billing-event-simulation`));
    expect(sim.body.dates.filter((d: any) => d.kind === 'scheduled').every((d: any) => d.date > TODAY)).toBe(true);
    expect(await payFor(res.body.product_set_id)).toBe(EXPECTED);
    await expectNormalCycle(m, p);

    // A later version carries the line as already paid: only the Product added now is owed.
    const other = await add(m, { product_id: await product('month', 10), starts_at: START });
    expect(Number((await review(other.body.product_set_id)).amount_due)).toBe(cents(stubFrom15(10, -3) + 30));
  });

  it('is independent of the start date of a plan in the same cart', async () => {
    const m = await member();
    const planSet = await auth(request.post('/product-sets')).send({ member_id: m, membership_plan_id: await plan(40), starts_at: monthDay(1, 1) });
    expect(planSet.status).toBe(201);
    const res = await add(m, { product_id: await product('month', 30), starts_at: START });
    expect(res.status).toBe(201);
    // The plan starts next month, so only the Product is due.
    expect(Number((await review(res.body.product_set_id)).amount_due)).toBe(EXPECTED);
  });

  it('charges a yearly Product in full on each anniversary, never prorated', async () => {
    const m = await member();
    const start = iso(new Date(Date.UTC(now.getUTCFullYear() - 2, now.getUTCMonth() - 1, 10)));
    const res = await add(m, { product_id: await product('year', 100), starts_at: start });
    expect(Number((await review(res.body.product_set_id)).amount_due)).toBe(300);
  });
});

describe('#4861 a start date in the future', () => {
  const START = monthDay(1, 15);

  it.each([['with no plan', false], ['beside a running plan', true]])('owes nothing now and its prorated stretch on that date, %s', async (_n, withPlan) => {
    const m = await member();
    if (withPlan) {
      const created = await auth(request.post('/product-sets')).send({ member_id: m, membership_plan_id: await plan(40), starts_at: TODAY });
      await payFor(created.body.id);
    }
    const p = await product('month', 30);
    const res = await add(m, { product_id: p, starts_at: START });
    expect(res.status).toBe(201);
    const setId = res.body.product_set_id;
    const r = await review(setId);
    expect(Number(r.amount_due)).toBe(0);
    expect(r.initial_payment.lines).toHaveLength(1);
    const [line] = r.initial_payment.lines;
    expect(String(line.effective_date).slice(0, 10)).toBe(START);
    expect(Number(line.scheduled_amount)).toBe(stubFrom15(30, 1));
    // #4916: the line states its prorated period as a plan's does, at the amount it will charge.
    const monthDays = Number(monthDay(2, 0).slice(8, 10));
    expect(line.fee_split).toEqual({
      prorated: { start: START, end: monthDay(2, 0), days: monthDays - 14, period_days: monthDays, amount: stubFrom15(30, 1) },
      prepaid: null,
    });
    expect(line.proration).toEqual({ days: monthDays - 14, period_days: monthDays });

    const done = await auth(request.post(`/product-sets/${setId}/activate`)).send({});
    expect(done.status).toBe(200);
    const rows = await billed(m, p);
    expect(rows[0]).toMatchObject({ event_type: 'charge_created', billing_date: START, amount: stubFrom15(30, 1) });
    expect(rows.slice(1).every((x: any) => x.billing_date >= monthDay(2, 1) && x.billing_date.endsWith('-01') && x.amount === 30)).toBe(true);
  });
});

describe('#4916 what the Initial Payment states of a proration', () => {
  const START = monthDay(1, 15);
  const monthDays = Number(monthDay(2, 0).slice(8, 10));
  const stretch = { days: monthDays - 14, period_days: monthDays };
  const lineOf = async (setId: number) => (await review(setId)).initial_payment.lines[0];

  it('states none for a Product that starts on a billing date', async () => {
    const res = await add(await member(), { product_id: await product('month', 30), starts_at: monthDay(1, 1) });
    const line = await lineOf(res.body.product_set_id);
    expect(Number(line.scheduled_amount)).toBe(30);
    expect([line.proration, line.fee_split]).toEqual([null, null]);
  });

  it('states it beside a Product\'s discount, at the discounted amount', async () => {
    const res = await add(await member(), { product_id: await product('month', 30), starts_at: START, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 50 });
    expect(res.status).toBe(201);
    const line = await lineOf(res.body.product_set_id);
    expect(line.fee_split.prorated).toMatchObject({ ...stretch, amount: stubFrom15(15, 1) });
    expect(line.proration).toEqual(stretch);
    expect(line.reasons).toHaveLength(1);
  });

  it('states it on a plan that starts later and also collects prepaid periods, moving no amount', async () => {
    const planId = await plan(40);
    await db.query('UPDATE membership_plans SET paid_periods = 2, pay_beforehand_periods = 2 WHERE id = ?', [planId]);
    const created = await auth(request.post('/product-sets')).send({ member_id: await member(), membership_plan_id: planId, starts_at: START });
    expect(created.status).toBe(201);
    const line = await lineOf(created.body.id);
    expect(line.fee_split.prepaid).toMatchObject({ periods: 2, amount: 80 });
    expect(line.proration).toEqual(stretch);
    expect(line.base_price).toBe(cents(stubFrom15(40, 1) + 80));
    expect(Number(line.scheduled_amount)).toBe(cents(stubFrom15(40, 1) + 80));
  });
});

describe('#4861 the request', () => {
  it('starts today when no date is given', async () => {
    const m = await member();
    const p = await product('month', 30);
    const res = await add(m, { product_id: p });
    const { rows } = await db.query<any>(
      `SELECT DATE_FORMAT(s.starts_at, '%Y-%m-%d') AS d FROM product_set_periodical_snapshots l
         JOIN product_periodical_snapshots s ON s.id = l.product_periodical_snapshot_id WHERE l.product_set_id = ?`, [res.body.product_set_id]);
    expect(rows).toEqual([{ d: TODAY }]);
  });

  it.each(['2026-02-30', '15/01/2026', 'tomorrow', 20260115])('refuses %s and adds nothing', async (starts_at) => {
    const m = await member();
    const res = await add(m, { product_id: await product('month', 30), starts_at });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_start_date');
    const { rows } = await db.query('SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ?', [gymId, m]);
    expect(rows).toHaveLength(0);
  });
});
