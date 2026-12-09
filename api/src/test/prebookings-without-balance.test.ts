// #4138: Home alerts staff to a member whose Pre-booked sessions in the next seven
// gym-local days have neither an available unit nor a regular purchase expected to
// replenish the service. Booked sessions are never counted, and a case leaves Home
// by itself once the balance, the pre-bookings or the renewal changes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';
import { bookMemberOnSession } from '../api/bookings';

let gymId: string;
let otherGymId: string;
let serviceId: number;
let productId: number;
let centerId: number;
let typeId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function member(): Promise<number> {
  return Number(must(await auth(request.post('/members')).send({ name: `Unfunded ${uniq()}`, email: `uf-${uniq()}@test.com`, default_center_id: centerId }), 'member').body.id);
}
/** A running plan including one session of the service. */
async function withPlan(memberId: number): Promise<number> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `UF Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, 1)',
    [gymId, planId, productId]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
  return Number(um);
}
async function event(daysAhead: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, activity_type_id, title, starts_at, ends_at, status, capacity)
     VALUES (?, ?, ?, 'UF', UTC_TIMESTAMP() + INTERVAL ? DAY, UTC_TIMESTAMP() + INTERVAL ? DAY + INTERVAL 1 HOUR, 'scheduled', 1)`,
    [gymId, centerId, typeId, daysAhead, daysAhead]);
  return Number(insertId);
}
const slotBook = (memberId: number, eventId: number) =>
  db.transaction((tx) => bookMemberOnSession(gymId, memberId, eventId, false, false, tx, false, 'Staff', undefined, true, true));

/** A member with one Booked session (their plan's one unit) and Pre-booked ones `daysAhead`. */
async function prebookedMember(...daysAhead: number[]): Promise<{ m: number; um: number }> {
  const m = await member();
  const um = await withPlan(m);
  expect((await slotBook(m, await event(1))).prebooked).toBeFalsy();
  for (const d of daysAhead) expect((await slotBook(m, await event(d))).prebooked).toBe(true);
  return { m, um };
}
async function alertFor(memberId: number, gym = gymId) {
  const res = must(await auth(request.get('/dashboard/home'), gym), 'home');
  const task = (res.body.tasks as any[]).find((t) => t.key === 'prebookings_without_balance');
  return { task, sample: task?.samples?.find((s: any) => s.id === memberId) };
}
const planSnapshots = (um: number) => 'UPDATE plan_snapshots SET %s WHERE gym_id = ? AND anchor_plan_snapshot_id = ' + Number(um);

beforeAll(async () => {
  gymId = await createTestGym('Unfunded Prebookings Gym');
  otherGymId = await createTestGym('Unfunded Prebookings Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gymId, 'UF Center', 'active']));
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `UF-PT-${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  ({ insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `UF Session ${uniq()}`]));
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  ({ insertId: typeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 1, 'active', 0)", [gymId, `UF-${uniq()}`]));
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, typeId, serviceId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Home: pre-booked sessions with no balance or renewal', () => {
  it('requires authentication', async () => {
    expect((await request.get('/dashboard/home').set('x-gym-id', gymId)).status).toBe(401);
  });

  it('stays silent while a running, auto-renewing plan will replenish the service', async () => {
    const { m } = await prebookedMember(3, 5);
    expect((await alertFor(m)).sample).toBeUndefined();
  });

  it('alerts when the plan will not auto-renew, counting only Pre-booked sessions inside seven days', async () => {
    const { m, um } = await prebookedMember(3, 5, 10);
    await db.query(planSnapshots(um).replace('%s', 'ends_after_cycle = 1'), [gymId]);
    const { task, sample } = await alertFor(m);
    // The Booked session (day 1) holds a reservation and the day-10 one is outside the window.
    expect(sample).toMatchObject({ id: m, sessions: 2, detail: expect.stringContaining('UF-PT-') });
    expect(task.count).toBeGreaterThanOrEqual(1);
    // Another gym never sees it.
    expect((await alertFor(m, otherGymId)).sample).toBeUndefined();
  });

  it('alerts only for the sessions after a cancelling plan ends', async () => {
    const { m, um } = await prebookedMember(2, 5);
    await db.query(planSnapshots(um).replace('%s', "status = 'active_cancel_at_period_end', ends_at = UTC_DATE() + INTERVAL 3 DAY"), [gymId]);
    expect((await alertFor(m)).sample).toMatchObject({ id: m, sessions: 1 });
  });

  it('alerts once the plan stops entitling, and resolves when the member has balance again', async () => {
    const { m, um } = await prebookedMember(4);
    must(await auth(request.post(`/user-memberships/${um}/pause`)).send({}), 'pause');
    expect((await alertFor(m)).sample).toMatchObject({ id: m, sessions: 1 });

    // A staff correction leaves one unit available beside the Booked session's reservation.
    must(await auth(request.post(`/members/${m}/professional-services/${serviceId}/adjust`)).send({ new_balance: 2, reason: 'gift' }), 'adjust');
    expect((await alertFor(m)).sample).toBeUndefined();
  });

  it('resolves when the pre-booking is cancelled', async () => {
    const { m, um } = await prebookedMember(4);
    await db.query(planSnapshots(um).replace('%s', 'ends_after_cycle = 1'), [gymId]);
    const { rows } = await db.query<any>(
      "SELECT id FROM calendar_event_bookings WHERE gym_id = ? AND member_id = ? AND status = 'pre_booked'", [gymId, m]);
    expect((await alertFor(m)).sample).toBeDefined();
    expect((await auth(request.delete(`/bookings/${rows[0].id}`))).status).toBe(204);
    expect((await alertFor(m)).sample).toBeUndefined();
  });
});
