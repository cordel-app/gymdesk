// Tests for payments-analytics.ts (#4912): GET /payments/dashboard/monthly-status, /debt-aging and
// /revenue, over the real stack. The combinations are in payments-analytics.unit.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
} from './helpers';

const PATHS = ['/payments/dashboard/monthly-status', '/payments/dashboard/debt-aging', '/payments/dashboard/revenue'];

const get = (gym: string, path: string) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function read(gym: string, path: string) {
  const res = await get(gym, path);
  expect(res.status).toBe(200);
  return res.body;
}

const TODAY = new Date().toISOString().slice(0, 10);
const MONTH = TODAY.slice(0, 7);
const YEAR = Number(TODAY.slice(0, 4));
const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const LAST_DAY = new Date(Date.UTC(YEAR, Number(MONTH.slice(5)), 0)).toISOString().slice(0, 10);

/** A gym on UTC, so its calendar is the one the test computes. */
async function freshGym(name: string, zone = 'UTC'): Promise<string> {
  const gym = await createTestGym(name);
  await createTestMembership(gym, 'admin');
  await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', [zone, gym]);
  return gym;
}

async function createMember(gym: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'PA Member', ?)`,
    [gym, `pa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`]);
  return Number(insertId);
}

async function createProduct(gym: string, type: string, chargeType: string | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, charge_type_id)
     VALUES (?, ?, ?, 10, (SELECT id FROM charge_types WHERE code = ?))`, [gym, `PA ${type}`, type, chargeType]);
  return Number(insertId);
}

async function createEvent(
  gym: string, memberId: number, amount: number, billingDate: string, opts: { overdue?: boolean; type?: string } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, source, amount, billing_date, overdue_at)
     VALUES (?, ?, ?, ?, 'system', ?, ?, ${opts.overdue ? 'UTC_TIMESTAMP()' : 'NULL'})`,
    [gym, memberId, await ensureTestProductSet(gym, memberId), opts.type ?? 'charge_created', amount, billingDate]);
  return Number(insertId);
}

async function createLine(gym: string, eventId: number, kind: string, amount: number, productId: number | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, product_id, item_name, amount) VALUES (?, ?, ?, ?, 'Line', ?)`,
    [gym, eventId, kind, productId, amount]);
  return Number(insertId);
}

async function createAttempt(
  gym: string, memberId: number, eventId: number | null, amount: number, status: string,
  opts: { method?: string; code?: string | null; source?: string; at?: string; refundOf?: number } = {},
): Promise<number> {
  const at = opts.at ?? new Date().toISOString().slice(0, 19).replace('T', ' ');
  const { insertId } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, method, payment_method_code, source,
                                   transaction_type, refund_of_payment_request_id, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [gym, memberId, eventId, amount, status, opts.method ?? 'provider', opts.code ?? null, opts.source ?? 'billing_run',
      opts.refundOf ? 'refund' : 'payment', opts.refundOf ?? null, at, status === 'completed' ? at : null]);
  return Number(insertId);
}

const amounts = (parts: { key: string; amount: number }[]) => Object.fromEntries(parts.map((p) => [p.key, p.amount]));

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('access', () => {
  it.each(PATHS)('%s needs a signed-in user of the gym who reads PAYMENTS', async (path) => {
    const gym = await createTestGym('PA Access Gym');
    expect((await request.get(path).set('x-gym-id', gym)).status).toBe(401);
    expect((await get(gym, path)).status).toBe(403);
    const nutrition = await createTestGym('PA Nutritionist Gym');
    await createTestMembership(nutrition, 'nutritionist');
    expect((await get(nutrition, path)).status).toBe(403);
    const accounting = await createTestGym('PA Accountant Gym');
    await createTestMembership(accounting, 'accountant');
    expect((await get(accounting, path)).status).toBe(200);
  });
});

describe('GET /payments/dashboard/monthly-status', () => {
  let gym: string;

  beforeAll(async () => {
    gym = await freshGym('PA Status Gym');
    const member = await createMember(gym);
    // Paid on the third attempt: it counts once, at the event's amount.
    const paid = await createEvent(gym, member, 60, LAST_DAY);
    await createAttempt(gym, member, paid, 60, 'failed', { at: `${MONTH}-01 00:00:01` });
    await createAttempt(gym, member, paid, 60, 'failed', { at: `${MONTH}-01 00:00:02` });
    await createAttempt(gym, member, paid, 60, 'completed');
    const failed = await createEvent(gym, member, 30, LAST_DAY);
    await createAttempt(gym, member, failed, 30, 'failed');
    await createEvent(gym, member, 10, LAST_DAY);
    await createEvent(gym, member, 5, LAST_DAY, { overdue: true });
  });

  it('breaks the current month down by status, and names what it leaves out', async () => {
    const body = await read(gym, PATHS[0]);
    expect(body.months).toHaveLength(18);
    expect(body.months[0].month).toBe(MONTH);
    expect(body.months[0].total).toBe(100);
    expect(body.months[0].statuses).toEqual([
      { key: 'paid', amount: 60, percent: 60 }, { key: 'failed', amount: 30, percent: 30 }, { key: 'scheduled', amount: 10, percent: 10 },
    ]);
    expect(body.months[0].excluded).toEqual([{ status: 'overdue', amount: 5 }]);
    expect(body.months[1].total).toBe(0);
  });

  it("adds up to the month's bar without its forecast", async () => {
    const body = await read(gym, PATHS[0]);
    const chart = await read(gym, '/financials/dashboard/monthly-billing');
    body.months.forEach((m: any, i: number) => {
      const excluded = m.excluded.reduce((s: number, e: any) => s + e.amount, 0);
      expect(m.total + excluded).toBeCloseTo(chart.months[i].paid + chart.months[i].scheduled, 2);
    });
  });
});

describe('GET /payments/dashboard/debt-aging', () => {
  it('ages the balance still owed on failed and overdue obligations', async () => {
    const gym = await freshGym('PA Aging Gym');
    const member = await createMember(gym);
    await createEvent(gym, member, 10, daysAgo(7), { overdue: true });
    await createEvent(gym, member, 20, daysAgo(8), { overdue: true });
    await createEvent(gym, member, 40, daysAgo(60), { overdue: true });
    await createEvent(gym, member, 80, daysAgo(61), { overdue: true });
    await createEvent(gym, member, 3, TODAY, { type: 'failed_billing' });
    // 15 of 50 already received, then a failed attempt for the rest.
    const partial = await createEvent(gym, member, 50, daysAgo(2));
    await createAttempt(gym, member, partial, 15, 'completed', { method: 'cash', at: `${daysAgo(2)} 08:00:00` });
    await createAttempt(gym, member, partial, 35, 'failed', { at: `${daysAgo(1)} 08:00:00` });
    // Resolved or not an obligation: in no bucket.
    const paid = await createEvent(gym, member, 99, daysAgo(5));
    await createAttempt(gym, member, paid, 99, 'completed');
    const cancelled = await createEvent(gym, member, 99, daysAgo(5), { overdue: true });
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [cancelled]);
    await createEvent(gym, member, 99, daysAgo(5));

    const body = await read(gym, PATHS[1]);
    expect(amounts(body.buckets)).toEqual({ days_1_7: 45, days_8_30: 20, days_31_60: 40, days_over_60: 80 });
    expect(body.total).toBe(185);
    expect(body.not_overdue).toBe(3);
  });

  it("counts the days to the gym's own date, and sees no other gym", async () => {
    const east = await freshGym('PA Kiritimati Gym', 'Pacific/Kiritimati');
    const body = await read(east, PATHS[1]);
    expect(body.today).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date()));
    expect(body.total).toBe(0);
    expect(body.buckets).toHaveLength(4);
  });
});

describe('GET /payments/dashboard/revenue', () => {
  let gym: string;

  // Collected this month: 100 automatic (60 fee + 40 merchandise, 40 refunded on the merchandise line),
  // 50 cash (sessions), 30 card terminal (locker), 20 Members App with no lines → 160 net.
  beforeAll(async () => {
    gym = await freshGym('PA Revenue Gym');
    const member = await createMember(gym);
    const [merch, sessions, locker] = [
      await createProduct(gym, 'merchandise'), await createProduct(gym, 'sessions'), await createProduct(gym, 'other', 'locker_rental'),
    ];
    const mixed = await createEvent(gym, member, 100, TODAY);
    await createLine(gym, mixed, 'membership_fee', 60);
    const merchLine = await createLine(gym, mixed, 'product', 40, merch);
    await createAttempt(gym, member, mixed, 100, 'failed', { code: 'monei' });
    const paid = await createAttempt(gym, member, mixed, 100, 'completed', { code: 'monei' });
    const refund = await createAttempt(gym, member, null, 40, 'completed', { code: 'monei', refundOf: paid });
    await db.query('INSERT INTO payment_refund_lines (gym_id, payment_request_id, billing_event_line_id, amount) VALUES (?, ?, ?, 40)', [gym, refund, merchLine]);
    await createAttempt(gym, member, null, 5, 'failed', { code: 'monei', refundOf: paid });

    const cash = await createEvent(gym, member, 50, TODAY);
    await createLine(gym, cash, 'product', 50, sessions);
    await createAttempt(gym, member, cash, 50, 'completed', { method: 'cash', code: 'cash', source: 'manual' });
    const card = await createEvent(gym, member, 30, TODAY);
    await createLine(gym, card, 'product', 30, locker);
    await createAttempt(gym, member, card, 30, 'completed', { method: 'card_terminal', code: 'card', source: 'manual' });
    const bare = await createEvent(gym, member, 20, TODAY);
    await createAttempt(gym, member, bare, 20, 'completed', { source: 'customer' });

    // No money, or money of another year.
    const waived = await createEvent(gym, member, 77, TODAY);
    await createAttempt(gym, member, waived, 77, 'completed', { method: 'waive', source: 'manual' });
    const pending = await createEvent(gym, member, 66, TODAY);
    await createAttempt(gym, member, pending, 66, 'pending');
    const old = await createEvent(gym, member, 500, `${YEAR - 1}-06-15`);
    await createAttempt(gym, member, old, 500, 'completed', { method: 'cash', code: 'cash', at: `${YEAR - 1}-06-15 10:00:00` });
  });

  it('nets the month by the method used and by type, both adding up to the total', async () => {
    const body = await read(gym, PATHS[2]);
    expect(body).toMatchObject({ period: 'month', month: MONTH, start: `${MONTH}-01`, end: LAST_DAY, total: 160 });
    expect(amounts(body.by_method)).toEqual({ monei: 60, members_app: 20, card: 30, cash: 50, other: 0 });
    expect(amounts(body.by_category)).toEqual({ memberships: 60, products: 0, professional_services: 50, rentals: 30, other: 20 });
  });

  it('covers the current calendar year, and states which', async () => {
    const body = await read(gym, `${PATHS[2]}?period=year`);
    expect(body).toMatchObject({ period: 'year', year: YEAR, start: `${YEAR}-01-01`, end: `${YEAR}-12-31`, total: 160 });
  });

  it('answers the month asked for', async () => {
    const body = await read(gym, `${PATHS[2]}?month=${YEAR - 1}-06`);
    expect(body.total).toBe(500);
    expect(amounts(body.by_method).cash).toBe(500);
  });

  it('cuts the period on the gym\'s midnight, not UTC\'s', async () => {
    const madrid = await freshGym('PA Madrid Gym', 'Europe/Madrid');
    const member = await createMember(madrid);
    const event = await createEvent(madrid, member, 25, `${YEAR - 1}-07-01`);
    // 23:30 UTC on June 30th is 01:30 on July 1st in Madrid.
    await createAttempt(madrid, member, event, 25, 'completed', { at: `${YEAR - 1}-06-30 23:30:00` });
    expect((await read(madrid, `${PATHS[2]}?month=${YEAR - 1}-06`)).total).toBe(0);
    expect((await read(madrid, `${PATHS[2]}?month=${YEAR - 1}-07`)).total).toBe(25);
  });

  it("never counts another gym's money, and refuses a malformed period", async () => {
    const other = await freshGym('PA Other Gym');
    const body = await read(other, PATHS[2]);
    expect(body.total).toBe(0);
    expect(body.by_category.every((c: any) => c.percent === 0)).toBe(true);
    for (const q of ['month=2027-13', 'month=x', 'period=week', 'month=2027-01&month=2027-02']) {
      expect((await get(other, `${PATHS[2]}?${q}`)).status).toBe(400);
    }
  });
});
