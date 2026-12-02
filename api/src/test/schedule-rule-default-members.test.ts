// #3090 stage 11 — `+ Add Schedule Rule` ticks by default every family member of
// the first plan regularly providing the Professional Service. The grid read
// (`GET /members/:id/personal-training-slots`) reports them per service as
// `default_member_ids`; a service with no regular source reports none.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestFamily, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let serviceId: number;
let packageServiceId: number;
let productId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Rule Default', `srd-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A two-member plan including four sessions of the test service. */
async function plan(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 2)`, [gymId, `SRD Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, 4)',
    [gymId, insertId, productId]);
  return Number(insertId);
}

/** Assigns the plan to `owner` for `beneficiaries` and activates it. */
async function runningPlan(owner: number, beneficiaries: number[]): Promise<number> {
  const um = await createTestDraftAssignment(gymId, owner, await plan());
  must(await auth(request.put(`/user-memberships/${um}/beneficiaries`)).send({ beneficiary_member_ids: beneficiaries }), 'beneficiaries');
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
  return um;
}

async function grantPackage(memberId: number) {
  const name = `SRD Pkg ${uniq()}`;
  const { insertId: cp } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 10, 100.00, 365, 'active')`,
    [gymId, name]);
  const { insertId: pid } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 10, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`, [gymId, name, cp]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, pid, packageServiceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status) VALUES (?, ?, ?, ?, 10, 'active')`,
    [gymId, memberId, cp, DateTime.utc().plus({ days: 90 }).toFormat('yyyy-MM-dd')]);
}

const defaultsOf = async (memberId: number, sid: number, gym = gymId) => {
  const res = await auth(request.get(`/members/${memberId}/personal-training-slots`), gym);
  return { status: res.status, ids: (res.body.professional_services ?? []).find((s: any) => s.professional_service_id === sid)?.default_member_ids };
};

beforeAll(async () => {
  gymId = await createTestGym('Schedule Rule Defaults Gym');
  otherGymId = await createTestGym('Schedule Rule Defaults Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `SRD-PT-${uniq()}`]));
  ({ insertId: packageServiceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `SRD-Pkg-${uniq()}`]));
  for (const sid of [serviceId, packageServiceId]) {
    await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, sid]);
  }
  ({ insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `SRD Session ${uniq()}`]));
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('#3090 stage 11: default members of a new schedule rule', () => {
  it('reports every beneficiary of the first plan providing the service, from any family member', async () => {
    const owner = await member(); const partner = await member(); const child = await member();
    await createTestFamily(gymId, owner, [partner, child]);
    await runningPlan(owner, [owner, partner]);
    // A later plan of the same family providing the service does not change the default.
    await runningPlan(child, [child, owner]);

    expect((await defaultsOf(owner, serviceId)).ids).toEqual([owner, partner].sort((a, b) => a - b));
    expect((await defaultsOf(child, serviceId)).ids).toEqual([owner, partner].sort((a, b) => a - b));
  });

  it('reports none for a service only a class package provides', async () => {
    const solo = await member();
    await createTestFamily(gymId, solo);
    await grantPackage(solo);
    const { status, ids } = await defaultsOf(solo, packageServiceId);
    expect(status).toBe(200);
    expect(ids).toEqual([]);
  });

  it('is tenant isolated and needs auth', async () => {
    const m = await member();
    expect((await defaultsOf(m, serviceId, otherGymId)).status).toBe(404);
    expect((await request.get(`/members/${m}/personal-training-slots`)).status).toBe(401);
  });
});
