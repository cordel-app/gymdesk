// #4881 stage 4 — a Product Set stores nothing of "its" plan: no Membership Plan, no end date, and the
// engine labels every plan by its own snapshot. What a cart starts on, charges, re-anchors and waives is the
// same whichever of its plans was added first.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const relabel = require('../infra/migrations/614_initial_payment_plan_line_keys.js');

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const dayFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = dayFromNow(0);
const day = (v: unknown) => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));
const staff = (method: 'post' | 'get' | 'put' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'NMP Member', `nmp-${uniq()}@t.com`]);
  return Number(insertId);
}
async function plan(price: number, unit: 'month' | 'year' = 'month'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 12, 0, 0)`, [gymId, `NMP-${price}-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query('INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, ?)',
    [gymId, insertId, unit]);
  return Number(insertId);
}
async function assign(owner: number, planId: number, startsAt: string): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: startsAt, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
/** A member's cart holding the given plans, assigned in that order. */
async function cart(plans: Array<{ price: number; startsAt: string; unit?: 'month' | 'year' }>) {
  const owner = await member();
  const ids: number[] = [];
  for (const p of plans) ids.push(await assign(owner, await plan(p.price, p.unit), p.startsAt));
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, ids, setId: Number(rows[0].id) };
}
const startOf = async (setId: number) =>
  day((await db.query<any>('SELECT starts_at FROM product_sets WHERE id = ?', [setId])).rows[0].starts_at);
const anchorOf = async (snapshotId: number) => day((await db.query<any>(
  'SELECT sch.anchor_date AS d FROM plan_snapshots s JOIN product_set_schedules sch ON sch.id = s.schedule_id WHERE s.id = ?', [snapshotId])).rows[0].d);
const review = async (setId: number) => {
  const res = await staff('get', `/product-sets/${setId}/review`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
/** The review's Initial Payment, told by price rather than by name or id. */
const charge = (body: any) => ({
  due: Number(body.amount_due),
  lines: body.initial_payment.lines
    .map((l: any) => ({ amount: Number(l.amount), base: Number(l.base_price ?? l.unit_price), deferred: l.deferred === true, date: l.future_date ?? null }))
    .sort((a: any, b: any) => a.base - b.base || a.amount - b.amount),
});
const planOrder = [['the first plan', 0], ['a further plan', 1]] as const;

beforeAll(async () => {
  gymId = await createTestGym('No main plan gym');
  otherGymId = await createTestGym('No main plan other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the order plans were added in decides nothing (#4881 stage 4)', () => {
  it('a cart starts on its earliest plan and owes the same, whichever plan came first', async () => {
    const now = { price: 40, startsAt: TODAY };
    const later = { price: 70, startsAt: dayFromNow(45) };
    const one = await cart([now, later]);
    const other = await cart([later, now]);
    expect(await startOf(one.setId)).toBe(TODAY);
    expect(await startOf(other.setId)).toBe(TODAY);
    const owed = charge(await review(one.setId));
    expect(owed.due).toBeGreaterThan(0);
    expect(charge(await review(other.setId))).toEqual(owed);
  });

  it.each(planOrder)('taking off %s starts the cart with the plan that stays', async (_name, index) => {
    const dates = [TODAY, dayFromNow(20)];
    const { ids, setId } = await cart(dates.map((startsAt, i) => ({ price: 30 + i * 20, startsAt })));
    const res = await staff('delete', `/user-memberships/${ids[index]}/draft`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await startOf(setId)).toBe(dates[1 - index]);
  });

  it.each(planOrder)('moving the start date of %s moves its own schedule and no other', async (_name, index) => {
    const { ids, setId } = await cart([
      { price: 300, startsAt: dayFromNow(10), unit: 'year' }, { price: 500, startsAt: dayFromNow(20), unit: 'year' }]);
    const kept = await anchorOf(ids[1 - index]);
    const moved = dayFromNow(5);
    const res = await staff('put', `/user-memberships/${ids[index]}`).send({ starts_at: moved });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await anchorOf(ids[index])).toBe(moved);
    expect(await anchorOf(ids[1 - index])).toBe(kept);
    expect(await startOf(setId)).toBe(moved);
  });

  it.each(planOrder)('a recurring Product may start after %s ends while the other plan runs on', async (_name, index) => {
    const { ids, setId } = await cart([{ price: 30, startsAt: TODAY }, { price: 50, startsAt: TODAY }]);
    const end = async (id: number, endsAt: string) => {
      const res = await staff('put', `/user-memberships/${id}`).send({ ends_at: endsAt });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const { insertId: productId } = await db.query(
      `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
       VALUES (?, ?, 'fee', 'month', 'active', 'public', 'EUR', '15.00', 'inclusive')`, [gymId, `Locker ${uniq()}`]);
    const add = () => staff('post', `/product-sets/${setId}/services`).send({ product_id: productId, starts_at: dayFromNow(60) });
    await end(ids[index], dayFromNow(40));
    await end(ids[1 - index], dayFromNow(50));
    // Both plans end before the Product would start.
    expect((await add()).status).toBe(400);
    await end(ids[1 - index], dayFromNow(90));
    const res = await add();
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });
});

describe('a plan\'s charge line is identified by its own snapshot (#4881 stage 4)', () => {
  const feeKeys = (body: any): string[] => body.initial_payment.lines.map((l: any) => String(l.line_key)).filter((k: string) => k.startsWith('fee:'));

  it('labels the first plan as every other one', async () => {
    const { ids, setId } = await cart([{ price: 30, startsAt: TODAY }, { price: 50, startsAt: TODAY }]);
    expect(feeKeys(await review(setId)).sort()).toEqual(ids.map((id) => `fee:${id}:0`).sort());
  });

  it('migration 614 keeps a waiver stored under the old label, and leaves every other one alone', async () => {
    const { ids, setId } = await cart([{ price: 30, startsAt: TODAY }, { price: 50, startsAt: TODAY }]);
    const { rows } = await db.query<any>('SELECT purchase_id FROM product_sets WHERE id = ?', [setId]);
    const purchaseId = Number(rows[0].purchase_id);
    const keys = async () => (await db.query<any>(
      'SELECT line_key FROM initial_payment_waivers WHERE purchase_id = ? ORDER BY id', [purchaseId])).rows.map((r: any) => String(r.line_key));
    // The previous release keyed the first plan by the set, and a prepayment or a repeated line by a suffix.
    const stored = [`fee:${setId}:0`, `item:${setId}:7:0#2`, `fee:${setId}:0:prepaid`, `fee:${ids[1]}:0`, `ref:${setId}`, `purchase:${setId}`, `fee:${setId}9:0`];
    for (const key of stored) await db.query('INSERT INTO initial_payment_waivers (gym_id, purchase_id, line_key) VALUES (?, ?, ?)', [gymId, purchaseId, key]);
    const knexLike = { raw: (sql: string) => db.query(sql) };
    await relabel.up(knexLike);
    expect(await keys()).toEqual([`fee:${ids[0]}:0`, `item:${ids[0]}:7:0#2`, `fee:${ids[0]}:0:prepaid`, `fee:${ids[1]}:0`, `ref:${setId}`, `purchase:${setId}`, `fee:${setId}9:0`]);
    const lines = (await review(setId)).initial_payment.lines;
    expect(lines.find((l: any) => l.line_key === `fee:${ids[0]}:0`)).toMatchObject({ waived: true, amount: 0 });
    await relabel.down(knexLike);
    expect(await keys()).toEqual(stored);
  });

  it('migration 614 passes over a choice whose new key is already stored', async () => {
    const { ids, setId } = await cart([{ price: 30, startsAt: TODAY }]);
    const { rows } = await db.query<any>('SELECT purchase_id FROM product_sets WHERE id = ?', [setId]);
    for (const key of [`fee:${setId}:0`, `fee:${ids[0]}:0`]) {
      await db.query('INSERT INTO initial_payment_waivers (gym_id, purchase_id, line_key) VALUES (?, ?, ?)', [gymId, rows[0].purchase_id, key]);
    }
    await relabel.up({ raw: (sql: string) => db.query(sql) });
    const { rows: after } = await db.query<any>('SELECT line_key FROM initial_payment_waivers WHERE purchase_id = ? ORDER BY id', [rows[0].purchase_id]);
    expect(after.map((r: any) => r.line_key)).toEqual([`fee:${setId}:0`, `fee:${ids[0]}:0`]);
  });
});

describe('GET /product-sets states no Membership Plan of its own (#4881 stage 4)', () => {
  it('lists every plan instead, and is tenant-scoped', async () => {
    const { ids, setId } = await cart([{ price: 30, startsAt: TODAY }, { price: 50, startsAt: TODAY }]);
    const res = await staff('get', `/product-sets/${setId}`);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('membership_plan_id');
    expect(res.body.plans.map((p: any) => Number(p.planInstanceKey))).toEqual(ids);
    expect((await staff('get', `/product-sets/${setId}`, otherGymId)).status).toBe(404);
  });
});
