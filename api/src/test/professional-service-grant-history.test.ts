// #3734 — a Professional Service balance's history records the grants: a purchased Sessions
// Product, a Membership Plan's Session Benefit and every renewal of the nightly run, each once.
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
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { runPlanAllowanceRenewals } from '../api/plan-allowance-renewals';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const day = (offset: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
let gymId: string;
let otherGymId: string;
let serviceId: number;
let sessionProductId: number;

const staff = (method: 'get' | 'post', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function sessionsProduct(units: number, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'sessions', ?, 'once', 'active', 'public', 'EUR', '50.00', 'inclusive')`,
    [gymId, name, units]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, insertId, serviceId]);
  return Number(insertId);
}

async function weeklyPlan(name: string, sessions: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 12, 0, 0)`, [gymId, name]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2025-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, action, frequency)
     VALUES (?, ?, ?, ?, 'waive', 'week')`, [gymId, insertId, sessionProductId, sessions]);
  return Number(insertId);
}

async function newMember(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'History Member', `grant-history-${uniq()}@t.com`]);
  return Number(insertId);
}

async function history(memberId: number, gym = gymId) {
  return staff('get', `/members/${memberId}/professional-services/${serviceId}/history`, gym);
}
const grants = (body: any[]) => body.filter((h) => h.kind === 'grant');

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-3734';
  gymId = await createTestGym('Grant history gym');
  otherGymId = await createTestGym('Grant history other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `PT ${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  sessionProductId = await sessionsProduct(1, `Session ${uniq()}`);
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('Professional Service balance history: grants (#3734)', () => {
  it('records the plan allowance and a purchased package once paid, the nightly renewals once each', async () => {
    const m = await newMember();
    const planName = `Weekly PT ${uniq()}`;
    const planId = await weeklyPlan(planName, 2);
    const assigned = must(await staff('post', `/membership-plans/${planId}/assign`)
      .send({ starts_at: day(0), owner_member_id: m, beneficiary_member_ids: [m] }), 'assign');
    const { rows } = await db.query<any>(
      `SELECT id FROM product_sets WHERE ${productSetOfLegacyAssignmentSql('?', 'product_sets')} ORDER BY id DESC LIMIT 1`,
      [assigned.body.id]);
    const setId = Number(rows[0].id);

    const packName = `Pack of 5 ${uniq()}`;
    const pack = await sessionsProduct(5, packName);
    must(await staff('post', `/members/${m}/product-purchases`).send({ product_id: pack, draft: true }), 'add to cart');

    // Nothing is granted while the plan and the purchase wait in the cart.
    expect(grants(must(await history(m), 'history').body)).toEqual([]);

    must(await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' }), 'pay cash');
    const paid = grants(must(await history(m), 'history').body);
    expect(paid.map((g: any) => [g.reason, g.quantity, g.source_name]).sort()).toEqual([
      ['plan_allowance', 2, planName],
      ['product_purchase', 5, packName],
    ]);
    for (const g of paid) {
      expect(g.actor).toBeTruthy();
      expect(g.member_id).toBe(m);
    }

    // The nightly run renews the weekly allowance; a second run on the same date grants nothing more.
    const inTwoWeeks = day(14);
    await runPlanAllowanceRenewals(inTwoWeeks);
    const afterRun = grants(must(await history(m), 'history').body);
    const renewals = afterRun.filter((g: any) => g.reason === 'plan_renewal');
    expect(renewals.length).toBeGreaterThan(0);
    for (const r of renewals) {
      expect(r.quantity).toBe(2);
      expect(r.actor).toBe('System');
      expect(r.source_name).toBe(planName);
    }
    await runPlanAllowanceRenewals(inTwoWeeks);
    expect(grants(must(await history(m), 'history').body)).toEqual(afterRun);

    // The history agrees with the balance: every granted unit is accounted for.
    const wallet = must(await staff('get', `/members/${m}/professional-services/wallet`), 'wallet').body
      .find((w: any) => w.professional_service_id === serviceId);
    expect(afterRun.reduce((sum: number, g: any) => sum + g.quantity, 0)).toBe(Number(wallet.total_items));

    expect((await history(m, otherGymId)).status).toBe(404);
  });

  it('records no grant for a purchase whose payment never completed', async () => {
    const m = await newMember();
    const pack = await sessionsProduct(4, `Unpaid ${uniq()}`);
    must(await staff('post', `/members/${m}/product-purchases`).send({ product_id: pack }), 'buy');
    expect(grants(must(await history(m), 'history').body)).toEqual([]);
  });
});
