// #4712 — `GET /me/product-sets/:id` names, per plan and per recurring Product, the latest payment
// made for it (what *View last payment* opens) and a Product's next scheduled one.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { activateWithEvents } from '../api/product-set-configuration';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);

const as = (clerk: string, method: 'get' | 'post', path: string, gid = gymId) => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](`/me${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
};

async function member(): Promise<{ clerk: string; id: number }> {
  const clerk = `me-lp-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'M', `${clerk}@t.com`, clerk]);
  return { clerk, id: Number(insertId) };
}

async function product(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'month', 'active', 'public', 'EUR', '10.00', 'inclusive')`, [gymId, name]);
  return Number(insertId);
}

async function plan(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'public')`, [gymId, name]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return Number(insertId);
}

/** The member's Active Product Set carrying the Products (and the plan, when given), through the real routes. */
async function activeSet(m: { clerk: string }, productIds: number[], planId?: number): Promise<number> {
  const draft = (await as(m.clerk, 'post', '/product-sets/draft')).body;
  for (const id of productIds) {
    expect((await as(m.clerk, 'post', `/product-sets/${draft.id}/services`).send({ product_id: id })).status).toBe(200);
  }
  if (planId) expect((await as(m.clerk, 'post', `/product-sets/${draft.id}/plans`).send({ membership_plan_id: planId })).status).toBe(200);
  await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: draft.id, today: TODAY }));
  return Number(draft.id);
}

async function paid(memberId: number, setId: number, date: string, lines: Array<{ productId?: number; name: string; amount?: number }>,
  over: { status?: string; payer?: number } = {}): Promise<number> {
  const total = lines.reduce((s, l) => s + (l.amount ?? 10), 0);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, payer_member_id, event_type, amount, source, billing_date, status)
     VALUES (?, ?, ?, ?, 'payment_recorded', ?, 'system', ?, ?)`,
    [gymId, setId, memberId, over.payer ?? memberId, total, date, over.status ?? 'paid']);
  for (const l of lines) {
    await db.query(
      `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, source, product_id, item_name, quantity, amount)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [gymId, insertId, l.productId ? 'product' : 'membership_fee', l.productId ? 'product' : 'plan', l.productId ?? null, l.name, l.amount ?? 10]);
  }
  return Number(insertId);
}

const view = async (clerk: string, setId: number) => {
  const res = await as(clerk, 'get', `/product-sets/${setId}`);
  expect(res.status).toBe(200);
  return res.body;
};

beforeAll(async () => {
  gymId = await createTestGym('Me Last Payments Gym');
  otherGymId = await createTestGym('Me Last Payments Other Gym');
});
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('last_payment / next_payment (#4712)', () => {
  it("names each plan's and Product's own latest payment, never a later one of something else", async () => {
    const m = await member();
    const locker = await product(`Locker-${uniq()}`);
    const towel = await product(`Towel-${uniq()}`);
    const sauna = await product(`Sauna-${uniq()}`);
    const planName = `Gold-${uniq()}`;
    const setId = await activeSet(m, [locker, towel, sauna], await plan(planName));
    // Lines started today; the payments below are today's or later, in the order they were made.
    await paid(m.id, setId, TODAY, [{ productId: locker, name: 'L' }, { name: planName }]);
    const lockerEvent = await paid(m.id, setId, TODAY, [{ productId: locker, name: 'L' }]);
    const planEvent = await paid(m.id, setId, TODAY, [{ name: planName }]);
    const towelEvent = await paid(m.id, setId, TODAY, [{ productId: towel, name: 'T' }]);
    // Not payments made: a rejected charge, and a line that charged nothing.
    await paid(m.id, setId, TODAY, [{ productId: locker, name: 'L' }], { status: 'failed' });
    await paid(m.id, setId, TODAY, [{ productId: sauna, name: 'S', amount: 0 }]);

    const body = await view(m.clerk, setId);
    expect(body.plans[0].last_payment).toEqual({ billing_event_id: planEvent, date: TODAY });
    const byProduct = new Map(body.lines.map((l: any) => [l.product_id, l.last_payment]));
    expect(byProduct.get(locker)).toEqual({ billing_event_id: lockerEvent, date: TODAY });
    expect(byProduct.get(towel)).toEqual({ billing_event_id: towelEvent, date: TODAY });
    expect(byProduct.get(sauna)).toBeNull();

    // The payment it names is one the Payments tab lists, on that day.
    const past = await as(m.clerk, 'get', `/billing-events/past?date_from=${TODAY}&date_to=${TODAY}&limit=50`);
    expect(past.body.items.map((e: any) => e.id)).toEqual(expect.arrayContaining([planEvent, lockerEvent, towelEvent]));
  });

  it('answers null before any payment, and the scheduled Billing Event of a Product held with no plan', async () => {
    const m = await member();
    const setId = await activeSet(m, [await product(`Locker-${uniq()}`)]);
    const { rows } = await db.query<any>(
      `SELECT DATE_FORMAT(billing_date, '%Y-%m-%d') AS date, amount FROM billing_events
        WHERE product_set_id = ? AND status = 'scheduled' ORDER BY billing_date LIMIT 1`, [setId]);
    expect(rows).toHaveLength(1);
    const [line] = (await view(m.clerk, setId)).lines;
    expect(line.last_payment).toBeNull();
    expect(line.next_payment).toEqual({ date: rows[0].date, amount: Number(rows[0].amount) });
  });

  it('never names a payment somebody else made, and is not readable from another gym', async () => {
    const m = await member();
    const payer = await member();
    const locker = await product(`Locker-${uniq()}`);
    const setId = await activeSet(m, [locker]);
    await paid(m.id, setId, TODAY, [{ productId: locker, name: 'L' }], { payer: payer.id });
    expect((await view(m.clerk, setId)).lines[0].last_payment).toBeNull();
    await createTestMembership(otherGymId, 'member', m.clerk);
    expect((await as(m.clerk, 'get', `/product-sets/${setId}`, otherGymId)).status).toBe(404);
  });
});
