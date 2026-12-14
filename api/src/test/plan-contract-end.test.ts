// #3726 — Auto Renew = No ends a contract after one complete cycle, against the
// real Express + MySQL stack: the catalogue Plan's simulations, a new
// assignment's frozen `plan_snapshots.ends_after_cycle`, its two simulations,
// its persisted obligations, and an assignment frozen before the change.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
  activateAssignment,
  onDate,
  calendarDayFromToday,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

function dayOffset(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function monthsFromToday(months: number): string {
  const d = new Date(`${dayOffset(0)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/**
 * The 1st of next month: a monthly plan's schedule date (#2125 M5c). A start between two schedule
 * dates counts the Billing Event Simulation's cycle from the next one, so the cycle-end assertions
 * start on a schedule date to hold on every day of the month.
 */
function firstOfNextMonth(): string {
  const d = new Date(`${dayOffset(0).slice(0, 8)}01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

function monthsFrom(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** The day before `date`. */
function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function createPlan(gymId: string, opts: {
  autoRenew: boolean; paid?: number | null; cadence?: { interval: number; unit: string };
}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans
       (gym_id, name, lifecycle_status, enrollment_status, member_limit, paid_periods)
     VALUES (?, ?, 'active', 'public', '1', ?)`,
    [gymId, `PCE-Plan-${uniq()}`, opts.paid ?? null],
  );
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 70, ?, 'active')`,
    [gymId, insertId, dayOffset(-365)],
  );
  const cadence = opts.cadence ?? { interval: 1, unit: 'month' };
  await db.query(
    `INSERT INTO billing_policies
       (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit, auto_renew)
     VALUES (?, ?, ?, ?, ?)`,
    [gymId, insertId, cadence.interval, cadence.unit, opts.autoRenew ? 1 : 0],
  );
  return insertId;
}

async function assignPlan(
  gymId: string, planId: number, startsAt: string = dayOffset(0),
): Promise<{ umId: number; memberId: number }> {
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'PCE Member', `pce-${uniq()}@test.com`],
  );
  const res = await request
    .post('/user-memberships')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ member_id: memberId, membership_plan_id: planId, starts_at: startsAt });
  expect(res.status).toBe(201);
  return { umId: res.body.id as number, memberId };
}

const getAssignment = async (gymId: string, umId: number) => {
  const res = await request.get(`/user-memberships/${umId}`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  expect(res.status).toBe(200);
  return res.body;
};

const snapshotFlag = async (umId: number) => {
  const { rows } = await db.query<any>(
    'SELECT ends_after_cycle FROM plan_snapshots WHERE anchor_plan_snapshot_id = ? ORDER BY id DESC LIMIT 1', [umId]);
  return Number(rows[0]?.ends_after_cycle);
};

describe('#3726 — non-renewing Plans end after one complete cycle', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('PCE Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('the catalogue Plan simulates one Billing Frequency period when nothing is configured', async () => {
    const planId = await createPlan(gymId, { autoRenew: false });
    // #4378 — on the monthly calendar's date, so the one period is a whole month with no stretch.
    const res = await onDate(calendarDayFromToday({ interval: 1, unit: 'month' }), () => request
      .get(`/membership-plans/${planId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId));
    expect(res.status).toBe(200);
    const timeline = res.body.example_timeline;
    expect(timeline.periods).toHaveLength(1);
    expect(timeline.periods[0].endsOn).not.toBeNull();
    expect(timeline.contractEnd).toBe(timeline.periods[0].endsOn);
    const sim = res.body.billing_event_simulation;
    expect(sim.contract_end).toBe(timeline.contractEnd);
    expect(sim.dates.every((g: any) => g.date <= sim.contract_end)).toBe(true);
  });

  it('a new assignment freezes the flag and its simulations stop at the cycle end', async () => {
    const planId = await createPlan(gymId, { autoRenew: false, paid: 2 });
    const start = firstOfNextMonth();
    const { umId } = await assignPlan(gymId, planId, start);
    expect(await snapshotFlag(umId)).toBe(1);

    const end = dayBefore(monthsFrom(start, 2));
    const body = await getAssignment(gymId, umId);
    expect(body.example_timeline.contractEnd).toBe(end);
    expect(body.example_timeline.periods).toHaveLength(2);
    expect(body.example_timeline.periods.at(-1).endsOn).toBe(end);
    expect(body.billing_event_simulation.contract_end).toBe(end);
    expect(body.billing_event_simulation.dates.every((g: any) => g.date <= end)).toBe(true);
  });

  it('the assignment keeps its frozen configuration when the catalogue changes', async () => {
    const planId = await createPlan(gymId, { autoRenew: false, paid: 2 });
    // On a schedule date, so the cycle counts from the start itself (#3764: a mid-month start
    // counts it from the first schedule date, as the Billing Event Forecast does).
    const start = firstOfNextMonth();
    const { umId } = await assignPlan(gymId, planId, start);
    await db.query('UPDATE billing_policies SET auto_renew = 1 WHERE membership_plan_id = ?', [planId]);
    await db.query('UPDATE membership_plans SET paid_periods = 6 WHERE id = ?', [planId]);
    const body = await getAssignment(gymId, umId);
    expect(body.example_timeline.contractEnd).toBe(dayBefore(monthsFrom(start, 2)));
    expect(body.billing_event_simulation.contract_end).toBe(body.example_timeline.contractEnd);
  });

  it('persists no obligation after the cycle end once activated', async () => {
    const planId = await createPlan(gymId, { autoRenew: false });
    const { umId, memberId } = await assignPlan(gymId, planId);
    await activateAssignment(gymId, umId);
    const end = dayBefore(monthsFromToday(1));
    const { rows } = await db.query<any>(
      `SELECT DATE_FORMAT(billing_date, '%Y-%m-%d') AS billing_date FROM billing_events
        WHERE gym_id = ? AND member_id = ? AND event_type = 'charge_created'`, [gymId, memberId]);
    expect(rows.filter((r: any) => r.billing_date > end)).toEqual([]);
  });

  it('a renewing Plan freezes no end', async () => {
    const planId = await createPlan(gymId, { autoRenew: true, paid: 2 });
    const { umId } = await assignPlan(gymId, planId);
    expect(await snapshotFlag(umId)).toBe(0);
    const body = await getAssignment(gymId, umId);
    expect(body.example_timeline.contractEnd).toBeNull();
    expect(body.billing_event_simulation.contract_end ?? null).toBeNull();
  });

  it('an assignment frozen before #3726 keeps billing its regular fee after the cycle', async () => {
    const planId = await createPlan(gymId, { autoRenew: false, paid: 1 });
    const { umId } = await assignPlan(gymId, planId);
    // A snapshot written before migration 513 holds the column's default.
    await db.query('UPDATE plan_snapshots SET ends_after_cycle = 0 WHERE anchor_plan_snapshot_id = ?', [umId]);
    const body = await getAssignment(gymId, umId);
    expect(body.example_timeline.contractEnd).toBeNull();
    // The trailing regular period is open-ended: billing does not stop (#1130 answer C).
    expect(body.example_timeline.periods.at(-1).endsOn).toBeNull();
    expect(body.example_timeline.periods.some((p: any) => p.status === 'pay_regular')).toBe(true);
  });
});
