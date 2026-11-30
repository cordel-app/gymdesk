// #3646 — completing an initial billing credits the Professional Service sessions it bought: a
// plan's waived Session Benefit and a one-time Sessions Product paid in the same cart. Integration
// against the real stack; only the online provider is stubbed.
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
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const today = () => new Date().toISOString().slice(0, 10);
let gymId: string;
let otherGymId: string;
let serviceId: number;
let sessionProductId: number;

const staff = (method: 'get' | 'post' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function sessionsProduct(units: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'sessions', ?, 'once', 'active', 'public', 'EUR', '50.00', 'inclusive')`,
    [gymId, `Clase individual ${uniq()}`, units]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, insertId, serviceId]);
  return Number(insertId);
}

/** A monthly plan whose Session Benefit waives `sessions` sessions of the test service. */
async function planWithWaivedSessions(sessions: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 12, 0, 0)`, [gymId, `Credit Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2025-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, action)
     VALUES (?, ?, ?, ?, 'waive')`, [gymId, insertId, sessionProductId, sessions]);
  return Number(insertId);
}

async function newMember(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Credit Member', `credit-${uniq()}@t.com`]);
  return Number(insertId);
}

/** The member's total balance for the test service, as the staff wallet reports it. */
async function balance(memberId: number, gym = gymId): Promise<number> {
  const res = must(await staff('get', `/members/${memberId}/professional-services/wallet`, gym), 'wallet');
  const row = (res.body as any[]).find((w) => w.professional_service_id === serviceId);
  return row ? Number(row.total_items) : 0;
}

async function assignPlan(planId: number, memberId: number): Promise<number> {
  const res = must(await staff('post', `/membership-plans/${planId}/assign`)
    .send({ starts_at: today(), owner_member_id: memberId, beneficiary_member_ids: [memberId] }), 'assign');
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE ${productSetOfLegacyAssignmentSql('?', 'product_sets')} ORDER BY id DESC LIMIT 1`, [res.body.id]);
  return Number(rows[0].id);
}

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-3646';
  gymId = await createTestGym('Initial billing credit gym');
  otherGymId = await createTestGym('Initial billing credit other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `PT ${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  sessionProductId = await sessionsProduct(1);
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('a plan\'s waived Session Benefit paid in cash (#3646)', () => {
  it('credits its sessions once the initial billing completes, and not before', async () => {
    const m = await newMember();
    const setId = await assignPlan(await planWithWaivedSessions(5), m);
    expect(await balance(m)).toBe(0);
    must(await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' }), 'pay cash');
    expect(await balance(m)).toBe(5);
    expect((await staff('get', `/members/${m}/professional-services/wallet`, otherGymId)).status).toBe(404);
  });
});

describe('a one-time Sessions Product paid with the initial billing (#3646)', () => {
  it('credits units × quantity once paid, not while it waits in the cart', async () => {
    const m = await newMember();
    const setId = await assignPlan(await planWithWaivedSessions(1), m);
    const pack = await sessionsProduct(5);
    must(await staff('post', `/members/${m}/product-purchases`).send({ product_id: pack, draft: true }), 'add to cart');
    expect(await balance(m)).toBe(0);
    must(await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' }), 'pay cash');
    expect(await balance(m)).toBe(1 + 5);
  });
});

describe('spending and unpaid purchases (#3646)', () => {
  it('a session attended is spent from the purchased package, once', async () => {
    const m = await newMember();
    const setId = await assignPlan(await planWithWaivedSessions(1), m);
    const pack = await sessionsProduct(3);
    must(await staff('post', `/members/${m}/product-purchases`).send({ product_id: pack, draft: true }), 'add to cart');
    must(await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' }), 'pay cash');
    expect(await balance(m)).toBe(4);
    const { insertId: typeId } = await db.query(
      "INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, ?, 10, 'active')", [gymId, `IBC-${uniq()}`]);
    await db.query(
      'INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, typeId, serviceId]);
    const attend = async () => {
      const { insertId: eventId } = await db.query(
        `INSERT INTO calendar_events (gym_id, activity_type_id, title, starts_at, ends_at, status, capacity)
         VALUES (?, ?, 'IBC', UTC_TIMESTAMP() - INTERVAL 2 HOUR, UTC_TIMESTAMP() - INTERVAL 1 HOUR, 'scheduled', 10)`, [gymId, typeId]);
      const { insertId: bookingId } = await db.query(
        `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, booked_at)
         VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP())`, [gymId, eventId, m]);
      must(await staff('post', `/bookings/${bookingId}/attendance`).send({ status: 'present' }), 'attendance');
      return bookingId;
    };
    // The plan's own session goes first (SPEND_ORDER), then the purchased package.
    await attend();
    const second = await attend();
    expect(await balance(m)).toBe(2);
    const { rows } = await db.query<any>(
      'SELECT source_kind FROM professional_service_consumptions WHERE calendar_event_booking_id = ?', [second]);
    expect(rows.map((r: any) => r.source_kind)).toEqual(['product_purchase']);
    // Marking it again spends nothing more.
    must(await staff('post', `/bookings/${second}/attendance`).send({ status: 'present' }), 'attendance again');
    expect(await balance(m)).toBe(2);
  });

  it('a purchase awaiting payment or abandoned grants nothing', async () => {
    const m = await newMember();
    const pack = await sessionsProduct(4);
    const res = must(await staff('post', `/members/${m}/product-purchases`).send({ product_id: pack }), 'buy');
    const { rows } = await db.query<any>(
      'SELECT status FROM product_session_snapshots WHERE gym_id = ? AND member_id = ? AND product_id = ?', [gymId, m, pack]);
    expect(rows.map((r: any) => r.status)).toEqual(['pending_payment']);
    expect(res.status).toBe(201);
    expect(await balance(m)).toBe(0);
    await db.query(
      "UPDATE product_session_snapshots SET status = 'cancelled' WHERE gym_id = ? AND member_id = ? AND product_id = ?", [gymId, m, pack]);
    expect(await balance(m)).toBe(0);
  });
});
