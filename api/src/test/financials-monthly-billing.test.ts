// #3576 — `GET /financials/dashboard/monthly-billing`, Finance → Dashboard's
// 18-month billing chart. Fixtures are inserted directly; the HTTP API is used
// only for the action under test (and to set up the Active Product Set).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateAssignment, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

const PATH = '/financials/dashboard/monthly-billing';

let gymId: string;
let otherGymId: string;
let memberId: number;
let setId: number;
let chargeTypeId: number;

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const todayIso = () => new Date().toISOString().slice(0, 10);

/** The 15th of the month `offset` months from now (UTC). */
function midMonth(offset: number): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 15)).toISOString().slice(0, 10);
}

function asAdmin(gid = gymId) {
  return request.get(PATH).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
}

async function insertEvent(amount: number, billingDate: string, opts: { cancelled?: boolean } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, member_id, product_set_id, event_type, charge_type_id, source, actor_user_id, amount, billing_date,
        is_scheduled, cancelled_at)
     VALUES (?, ?, ?, 'payment_recorded', ?, 'system', NULL, ?, ?, 0, ?)`,
    [gymId, memberId, setId, chargeTypeId, amount, billingDate, opts.cancelled ? new Date() : null],
  );
  return insertId;
}

async function insertPayment(eventId: number, amount: number, status: 'completed' | 'pending', completedAt: string | null) {
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
        source, created_at, completed_at)
     VALUES (?, ?, ?, 'EUR', ?, ?, ?, 'monei', UUID(), 'billing_run', NOW(), ?)`,
    [gymId, memberId, amount, chargeTypeId, eventId, status, completedAt],
  );
}

beforeAll(async () => {
  gymId = await createTestGym('Monthly Billing Gym');
  otherGymId = await createTestGym('Monthly Billing Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee'");
  chargeTypeId = rows[0].id;
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Chart Member', `mbc-${uniq()}@test.com`]);
  memberId = m.insertId;

  const plan = await db.query(
    `INSERT INTO membership_plans
       (gym_id, name, lifecycle_status, enrollment_status, member_limit, free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`,
    [gymId, `MBC-Plan-${uniq()}`],
  );
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, DATE_SUB(CURDATE(), INTERVAL 1 YEAR), 'active')`,
    [gymId, plan.insertId],
  );
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gymId, plan.insertId],
  );
  const res = await request.post('/user-memberships')
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
    .send({ member_id: memberId, membership_plan_id: plan.insertId, starts_at: todayIso() });
  expect(res.status).toBe(201);
  await activateAssignment(gymId, res.body.id);
  const s = await db.query<{ id: number }>(
    "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, memberId]);
  setId = s.rows[0].id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('auth and tenancy', () => {
  it('returns 401 without auth', async () => {
    const res = await request.get(PATH).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it("another gym's chart carries none of this gym's amounts", async () => {
    const res = await asAdmin(otherGymId);
    expect(res.status).toBe(200);
    expect(res.body.months).toHaveLength(18);
    expect(res.body.months.every((m: { total: number }) => m.total === 0)).toBe(true);
  });
});

describe('GET /financials/dashboard/monthly-billing', () => {
  it('covers 18 months from the current one, each later month billing the plan once (scheduled or forecasted)', async () => {
    const res = await asAdmin();
    expect(res.status).toBe(200);
    expect(res.body.months).toHaveLength(18);
    expect(res.body.months[0].month).toBe(todayIso().slice(0, 7));
    // Every month after the current one bills the monthly fee exactly once: the persisted
    // window as Scheduled and the rest as Forecasted, never both for one period.
    for (const m of res.body.months.slice(1)) {
      expect(m.total).toBe(50);
      expect(m.scheduled + m.forecasted).toBe(50);
    }
    expect(res.body.months.slice(1).some((m: { scheduled: number }) => m.scheduled === 50)).toBe(true);
    expect(res.body.months.slice(1).some((m: { forecasted: number }) => m.forecasted === 50)).toBe(true);
  });

  it('counts an event due later but paid this month in the current month only, and ignores a cancelled one', async () => {
    const before = (await asAdmin()).body.months;
    const { rows: countBefore } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ?', [gymId]);

    // Due in three months, paid today.
    const prepaid = await insertEvent(30, midMonth(3));
    await insertPayment(prepaid, 30, 'completed', `${todayIso()} 09:00:00`);
    // Due in four months, a pending attempt: counted where it is due.
    const pending = await insertEvent(12, midMonth(4));
    await insertPayment(pending, 12, 'pending', null);
    // Cancelled: nowhere.
    await insertEvent(99, midMonth(5), { cancelled: true });

    const res = await asAdmin();
    expect(res.status).toBe(200);
    const after = res.body.months;
    expect(after[0].paid - before[0].paid).toBeCloseTo(30, 2);
    expect(after[0].total - before[0].total).toBeCloseTo(30, 2);
    expect(after[3].total).toBe(before[3].total);
    expect(after[4].total - before[4].total).toBeCloseTo(12, 2);
    expect(after[5].total).toBe(before[5].total);

    // Read-only: the chart wrote no Billing Event.
    const { rows: countAfter } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ?', [gymId]);
    expect(Number(countAfter[0].n)).toBe(Number(countBefore[0].n) + 3);
  });
});
