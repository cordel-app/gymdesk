// #3952 — `billing_events.created_at` and `payment_requests.created_at` default to the session's
// `CURRENT_TIMESTAMP`, and the 24-hour checkout deadline is derived from them (`checkout-deadline.ts`)
// and compared with `UTC_TIMESTAMP()`. Every pooled connection therefore runs on UTC whatever the
// server's own time zone is (`establishUtcSession()` in `infra/db.ts`), so a member, staff or
// system write stores the real UTC instant and the deadline falls 24 elapsed hours later.
// Integration against the real stack; only the payment provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    createPaymentRequest: async (p: { orderId: string }) => ({
      providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
    }),
    executeRecurring: async () => ({ success: true, providerRef: `ref-${Math.random()}`, providerStatus: 'SUCCEEDED' }),
  }),
}));

import mysql from 'mysql2/promise';
import { verifyToken } from '@clerk/backend';
import { db, establishUtcSession } from '../infra/db';
import { withMemberPay } from './memberPay';
import { startCheckoutDeadline } from '../api/checkout-deadline';
import { selectDueCheckoutEvents } from '../api/checkout-expiry';
import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { syncBillingEventStatuses } from '../api/billing-event-persisted-status';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const DAY_MS = 24 * 3600 * 1000;
const staff = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const one = async (sql: string, params: unknown[]) => (await db.query<any>(sql, params)).rows[0];

/** A stored DATETIME read through the pool (`timezone: 'Z'`) is within a minute of the real now. */
function expectNow(value: Date, before: number, after: number) {
  expect(value.getTime()).toBeGreaterThanOrEqual(before - 60_000);
  expect(value.getTime()).toBeLessThanOrEqual(after + 60_000);
}

beforeAll(async () => {
  gymId = await createTestGym('UTC Checkout Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the UTC session contract (#3952)', () => {
  it('every pooled connection runs on UTC, on a plain query and inside a transaction', async () => {
    const reads = await Promise.all(Array.from({ length: 12 }, () =>
      db.query<{ tz: string }>('SELECT @@session.time_zone AS tz')));
    for (const r of reads) expect(r.rows[0].tz).toBe('+00:00');
    const inTx = await db.transaction((tx) => tx.query<{ tz: string }>('SELECT @@session.time_zone AS tz'));
    expect(inTx.rows[0].tz).toBe('+00:00');
  });

  it('a non-UTC session stores a shifted created_at, and the contract makes it the UTC instant and the deadline 24 h later', async () => {
    const conn = await mysql.createConnection({
      host: process.env.CORDEL_FITNESS_DB_HOST!.split(':')[0],
      port: Number(process.env.CORDEL_FITNESS_DB_HOST!.split(':')[1] ?? 3306),
      user: process.env.CORDEL_FITNESS_DB_USER, password: process.env.CORDEL_FITNESS_DB_PASSWORD,
      database: process.env.CORDEL_FITNESS_DB_NAME, timezone: 'Z',
    });
    try {
      const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
        [gymId, 'Session Member', `utc-${uniq()}@t.com`]);
      const insertEvent = async () => {
        const [res] = await conn.execute<mysql.ResultSetHeader>(
          `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount)
           VALUES (?, ?, 'product_purchase', 'system', 10)`, [gymId, memberId]);
        return res.insertId;
      };
      const offsetHours = async (id: number) => {
        const [rows] = await conn.query<any[]>(
          `SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), created_at) AS m FROM billing_events WHERE id = ?`, [id]);
        return Math.round(Number(rows[0].m) / 60);
      };

      // Without the contract the column default follows the session's zone.
      await conn.query("SET time_zone = '+05:00'");
      expect(await offsetHours(await insertEvent())).toBe(5);

      // The function every pooled connection runs first puts it back on UTC.
      const core = (conn as any).connection;
      await new Promise<void>((resolve, reject) => {
        establishUtcSession(core, reject);
        core.query('SELECT 1', (err: Error | null) => (err ? reject(err) : resolve()));
      });
      const before = Date.now();
      const id = await insertEvent();
      expect(await offsetHours(id)).toBe(0);
      await startCheckoutDeadline({ query: async (sql: string, params?: any[]) => {
        const [r] = await conn.execute(sql, params ?? []);
        return { rows: [], rowCount: (r as any).affectedRows, insertId: 0 };
      } }, gymId, id);
      const row = await one('SELECT created_at, expires_at FROM billing_events WHERE id = ?', [id]);
      expectNow(row.created_at, before, Date.now());
      expect(row.expires_at.getTime() - row.created_at.getTime()).toBe(DAY_MS);
      // Not due now; due once the clock reaches the deadline.
      await syncBillingEventStatuses(db, [id]);
      expect(await selectDueCheckoutEvents(db)).not.toContainEqual(expect.objectContaining({ id }));
    } finally {
      await conn.end();
    }
  });
});

describe('checkout creation paths store UTC instants (#3952)', () => {
  async function member(): Promise<{ clerk: string; id: number }> {
    const clerk = `utc-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
      [gymId, 'UTC Member', `${clerk}@t.com`, clerk]);
    return { clerk, id: insertId };
  }
  const asMember = (clerk: string, path: string) => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    return request.post(`/me/cart${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  };
  async function product(): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
       VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', '5.00', 'inclusive')`, [gymId, `P-${uniq()}`]);
    return insertId;
  }

  it('member: a cart checkout writes its event and attempt at the UTC instant, the deadline 24 h after the attempt', async () => {
    const m = await member();
    await asMember(m.clerk, '/purchases').send({ product_id: await product() });
    const before = Date.now();
    const res = await asMember(m.clerk, '/checkout').send({});
    expect(res.status).toBe(201);
    const after = Date.now();
    const ev = await one('SELECT created_at, expires_at FROM billing_events WHERE id = ?', [res.body.billingEventId]);
    const pr = await one('SELECT created_at FROM payment_requests WHERE billing_event_id = ? ORDER BY id DESC', [res.body.billingEventId]);
    expectNow(ev.created_at, before, after);
    expectNow(pr.created_at, before, after);
    expect(ev.expires_at.getTime() - pr.created_at.getTime()).toBe(DAY_MS);
  });

  it('staff: sending a Product Set to the Members App and Pay now in cash write UTC instants', async () => {
    const m = await member();
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit) VALUES (?, ?, 'active', 'public', '1')`,
      [gymId, `Plan-${uniq()}`]);
    await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, planId]);
    await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    const before = Date.now();
    const d = await staff(request.post('/product-sets')).send({ member_id: m.id, membership_plan_id: planId, starts_at: TODAY });
    expect(d.status).toBe(201);
    // #4121: the hand-off writes no Billing Event; the member's Pay writes it.
    const sent = await withMemberPay(await staff(request.post(`/product-sets/${d.body.id}/pay`)).send({ method: 'members_app' }));
    expect(sent.status).toBe(201);
    const eventId = Number(sent.body.billing_event_id);
    const ev = await one('SELECT created_at, expires_at FROM billing_events WHERE id = ?', [eventId]);
    expectNow(ev.created_at, before, Date.now());
    // The deadline runs from the member's attempt (#3865's reset), which may be
    // written a second after the event.
    const attempt = await one('SELECT created_at FROM payment_requests WHERE billing_event_id = ? ORDER BY id DESC', [eventId]);
    expect(ev.expires_at.getTime() - attempt.created_at.getTime()).toBe(DAY_MS);

    const paid = await staff(request.post(`/payments/billing-events/${eventId}/pay-now`)).send({ method: 'cash' });
    expect(paid.status).toBeLessThan(300);
    const pr = await one('SELECT created_at FROM payment_requests WHERE billing_event_id = ? ORDER BY id DESC', [eventId]);
    expectNow(pr.created_at, before, Date.now());
  });

  it('system: the billing run writes its attempt at the UTC instant', async () => {
    const m = await member();
    const { insertId: setId } = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gymId, m.id, TODAY]);
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, m.id]);
    const before = Date.now();
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
       VALUES (?, ?, 'charge_created', 'system', 25, ?, ?, 'automated')`, [gymId, m.id, setId, TODAY]);
    await syncBillingEventStatuses(db, [eventId]);
    await executeDueScheduledEvents({ today: TODAY, gymId });
    const ev = await one('SELECT created_at FROM billing_events WHERE id = ?', [eventId]);
    const pr = await one('SELECT created_at FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expectNow(ev.created_at, before, Date.now());
    expectNow(pr.created_at, before, Date.now());
  });
});
