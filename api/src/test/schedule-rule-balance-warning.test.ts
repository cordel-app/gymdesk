/**
 * #3895 stage 4 — the save-time balance warning of `+ Add Schedule Rule`:
 *
 *   10. Saving a rule checks each selected member's bookings inside the next seven
 *       days against their available balance before any write; a shortfall answers
 *       `409 balance_shortfall` naming the member and the shortfall, and nothing is
 *       stored or booked. Accept (`confirm_balance_shortfall: true`) saves through
 *       the ordinary booking path. Rules saved earlier for the same member count,
 *       through the units their bookings reserved.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

const SQL = 'yyyy-MM-dd HH:mm:ss';
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

let gymId: string;
let serviceId: number;
let productId: number;
let activityId: number;
/** Two weekly times, each with one occurrence inside the horizon (in three days). */
const weekday = DateTime.utc().plus({ days: 3 }).weekday;

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `bw-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A running plan including `sessions` sessions of the service. */
async function withPlan(memberId: number, sessions: number): Promise<void> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `BW Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, ?)',
    [gymId, planId, productId, sessions]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
}

async function slotsOf(memberId: number) {
  const grid = must(await auth(request.get(`/members/${memberId}/personal-training-slots`)), 'grid').body;
  const slots = grid.days.flatMap((d: any) => d.slots)
    .filter((s: any) => s.professional_service_id === serviceId)
    .sort((a: any, b: any) => a.start_time.localeCompare(b.start_time));
  expect(slots.length).toBe(2);
  return slots.map((s: any) => ({
    weekday: s.weekday, start_time: s.start_time, end_time: s.end_time,
    activity_type_id: s.activity_type_id, professional_service_id: s.professional_service_id,
    center_id: s.center_id ?? null,
  }));
}

const saveRule = (memberId: number, slots: unknown[], extra: Record<string, unknown> = {}) =>
  auth(request.post(`/members/${memberId}/personal-training-slots/entries`)).send({ slots, member_ids: [memberId], ...extra });

async function written(memberId: number) {
  const { rows: pattern } = await db.query<any>(
    'SELECT COUNT(*) AS n FROM member_recurring_slots WHERE gym_id = ? AND member_id = ?', [gymId, memberId]);
  const { rows: bookings } = await db.query<any>(
    "SELECT COUNT(*) AS n FROM calendar_event_bookings WHERE gym_id = ? AND member_id = ? AND status IN ('booked', 'pre_booked')",
    [gymId, memberId]);
  return { pattern: Number(pattern[0].n), bookings: Number(bookings[0].n) };
}

beforeAll(async () => {
  gymId = await createTestGym('Balance Warning Gym');
  await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
  await createTestMembership(gymId, 'admin');
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `BW-PT-${uniq()}`]));
  serviceId = Number(serviceId);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  ({ insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `BW Session ${uniq()}`]));
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  ({ insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 5, 'active', 0)", [gymId, `BW-${uniq()}`]));
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);

  const now = DateTime.utc();
  let cursor = now.plus({ days: 1 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  while (cursor < now.plus({ months: 2 })) {
    for (const hour of [9, 11]) {
      const start = cursor.set({ hour });
      await db.query(
        `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status, capacity)
         VALUES (?, 'BW', ?, ?, ?, 'scheduled', 5)`,
        [gymId, activityId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
    }
    cursor = cursor.plus({ weeks: 1 });
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Save-time balance warning', () => {
  it('refuses a rule whose next-seven-day bookings exceed the balance, writing nothing', async () => {
    const m = await member('Short Member');
    await withPlan(m, 1);
    const slots = await slotsOf(m);

    const res = await saveRule(m, slots);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('balance_shortfall');
    expect(res.body.shortfalls).toEqual([expect.objectContaining({
      member_id: m, member_name: 'Short Member', professional_service_id: serviceId,
      needed: 2, available: 1, shortfall: 1,
    })]);
    expect(await written(m)).toEqual({ pattern: 0, bookings: 0 });
  });

  it('Accept saves through the ordinary booking path: the covered date reserved, the rest Pre-booked', async () => {
    const m = await member('Accepting Member');
    await withPlan(m, 1);
    const slots = await slotsOf(m);

    const res = must(await saveRule(m, slots, { confirm_balance_shortfall: true }), 'accept');
    expect(res.status).toBe(201);
    const after = await written(m);
    expect(after.pattern).toBe(2);
    expect(after.bookings).toBe(res.body.created);
    // No unit was granted: one reserved, the other inside-horizon date Pre-booked.
    const wallet = must(await auth(request.get(`/members/${m}/professional-services/wallet`)), 'wallet').body
      .find((w: any) => w.professional_service_id === serviceId);
    expect(Number(wallet.booked_items)).toBe(1);
    expect(Number(wallet.total_items)).toBe(1);
  });

  it('saves without a warning when the balance covers the next seven days', async () => {
    const m = await member('Covered Member');
    await withPlan(m, 5);
    const slots = await slotsOf(m);
    const res = must(await saveRule(m, slots), 'save');
    expect(res.status).toBe(201);
    expect((await written(m)).pattern).toBe(2);
  });

  it('counts the units a rule saved earlier for the same member reserved', async () => {
    const m = await member('Repeat Member');
    await withPlan(m, 1);
    const [first, second] = await slotsOf(m);

    must(await saveRule(m, [first]), 'first rule');
    // #4137: the first rule reserved the only unit, so nothing is available and
    // the save is refused outright rather than warned about.
    const res = await saveRule(m, [second]);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_available_balance');
    expect((await written(m)).pattern).toBe(1);
  });

  it('a confirmation other than true still asks', async () => {
    const m = await member('String Confirm Member');
    await withPlan(m, 1);
    const res = await saveRule(m, await slotsOf(m), { confirm_balance_shortfall: 'true' });
    expect(res.status).toBe(409);
    expect(await written(m)).toEqual({ pattern: 0, bookings: 0 });
  });
});
