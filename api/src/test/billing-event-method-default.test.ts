// #4904: every new Billing Event is written with its payer's Default Payment Method, and migration
// 619 gives the scheduled ones from before the method their payer has now.
import knexFactory from 'knex';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => Object.assign(Object.create(mod.getPaymentProvider()), {
      createPaymentRequest: async (p: { orderId: string }) => ({ providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' }),
    }),
  };
});

import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require('../infra/migrations/619_billing_events_payment_method_backfill.js');

let gymId: string;
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const TODAY = day(0);
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Event Default Method Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => { await cleanupTestGyms(); await db.end(); });

async function member(method: string | null = null): Promise<number> {
  return Number((await db.query('INSERT INTO members (gym_id, name, email, default_payment_method) VALUES (?, ?, ?, ?)',
    [gymId, 'Default Method Member', `edm-${uniq()}@test.com`, method])).insertId);
}
async function activeSet(memberId: number): Promise<number> {
  return Number((await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gymId, memberId, day(-40)])).insertId);
}
async function monthlyPlan(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `EDM-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, 40, ?, 'active')`,
    [gymId, insertId, day(-365)]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
const eventsOf = async (memberId: number) => (await db.query<any>(
  'SELECT id, event_type, status, payment_method FROM billing_events WHERE gym_id = ? AND member_id = ? ORDER BY id', [gymId, memberId])).rows;

/** Buys a monthly plan, collected in cash, whatever the member's default is. */
async function buyPlan(memberId: number) {
  const set = await auth(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: await monthlyPlan(), starts_at: TODAY });
  expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  const paid = await auth(request.post(`/product-sets/${set.body.id}/pay`)).send({ method: 'cash' });
  expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300);
}

describe('a new Billing Event holds its payer Default Payment Method (#4904)', () => {
  it.each([['members_app', 'members_app'], [null, 'automated']])(
    'a purchased plan with default %s: the initial event and every scheduled one hold %s', async (stored, expected) => {
      const memberId = await member(stored);
      await buyPlan(memberId);
      const events = await eventsOf(memberId);
      expect(events.some((e) => e.event_type === 'payment_recorded')).toBe(true);
      expect(events.filter((e) => e.status === 'scheduled').length).toBeGreaterThan(0);
      expect(events.map((e) => e.payment_method)).toEqual(events.map(() => expected));
    });

  it('takes the default of the Family Owner who pays, not the member it is for', async () => {
    const owner = await member('cash');
    const child = await member('card');
    await createTestFamily(gymId, owner, [child]);
    await activeSet(child);
    const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE active = TRUE LIMIT 1");
    for (const path of ['/billing-events', '/payments']) {
      const res = await auth(request.post(path)).send({ event_type: 'charge_created', member_id: child, amount: 10, charge_type_id: rows[0].id });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const events = await eventsOf(child);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((e) => e.payment_method)).toEqual(events.map(() => 'cash'));
  });

  it('writes no method, never another one, when the stored default is not a known method', async () => {
    const memberId = await member('bitcoin');
    await buyPlan(memberId);
    const events = await eventsOf(memberId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.payment_method === null)).toBe(true);
  });

  it('later changes of the default reach the event only through the #4897 change, and the event keeps what it holds', async () => {
    const memberId = await member('cash');
    await buyPlan(memberId);
    const res = await auth(request.put(`/members/${memberId}/default-payment-method`)).send({ default_payment_method: 'card' });
    expect(res.status).toBe(200);
    const events = await eventsOf(memberId);
    for (const e of events) expect(e.payment_method).toBe(e.status === 'scheduled' ? 'card' : 'cash');
  });
});

describe('migration 619 (#4904)', () => {
  const run = async () => {
    const [host, port] = String(process.env.CORDEL_FITNESS_DB_HOST).split(':');
    const knex = knexFactory({
      client: 'mysql2',
      connection: {
        host, port: Number(port ?? 3306), database: process.env.CORDEL_FITNESS_DB_NAME,
        user: process.env.CORDEL_FITNESS_DB_USER, password: process.env.CORDEL_FITNESS_DB_PASSWORD,
      },
    });
    try { await migration.up(knex); } finally { await knex.destroy(); }
  };
  async function legacy(memberId: number, opts: { set?: string; payer?: number; method?: string; type?: string; day?: number } = {}): Promise<number> {
    const { rows } = await db.query<{ id: number }>("SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    const setId = rows[0]?.id ?? await activeSet(memberId);
    const { insertId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
       VALUES (?, ?, ?, ?, 'system', 25, ?, ?, ?)`,
      [gymId, memberId, opts.payer ?? null, opts.type ?? 'charge_created', setId, day(opts.day ?? 10), opts.method ?? null]);
    if (opts.set) await db.query(`UPDATE billing_events SET ${opts.set} WHERE id = ?`, [insertId]);
    return Number(insertId);
  }
  const read = async (ids: number[]) => {
    const { rows } = await db.query<any>(`SELECT id, status, payment_method, modified_at FROM billing_events WHERE id IN (${ids.join(', ')})`);
    return ids.map((id) => rows.find((r: any) => Number(r.id) === id));
  };

  it('fills scheduled events from their payer, keeps chosen methods and every other status, and can run twice', async () => {
    const cash = await member('cash');
    const child = await member('card');
    await createTestFamily(gymId, cash, [child]);
    const automated = await member();
    const invalid = await member('bitcoin');
    const filled = [
      await legacy(cash), await legacy(cash, { day: -1 }), await legacy(child), await legacy(child, { payer: automated }), await legacy(automated),
    ];
    const untouched = [
      await legacy(automated, { method: 'members_app' }),
      await legacy(automated, { type: 'failed_billing' }),
      await legacy(automated, { set: 'overdue_at = UTC_TIMESTAMP()' }),
      await legacy(automated, { set: 'cancelled_at = UTC_TIMESTAMP()' }),
      await legacy(automated, { type: 'waived_billing' }),
      await legacy(invalid),
    ];
    const before = await read(untouched);
    expect(before.map((e) => e.status)).toEqual(['scheduled', 'failed', 'overdue', 'cancelled', 'waived', 'scheduled']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await run();
      const once = await read(filled);
      expect(once.map((e) => e.payment_method)).toEqual(['cash', 'cash', 'cash', 'automated', 'automated']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('without one'));
      await run();
      expect(await read(filled)).toEqual(once);
    } finally { warn.mockRestore(); }
    expect(await read(untouched)).toEqual(before);
  });
});
