// #3682 — an Individual Product a Membership Plan includes goes to the members the plan covers,
// exactly as its Sessions do, and never to the family owner merely because they pay. The bug: the
// Draft's lines were allocated when it was created, while its only beneficiary was the owner, and
// the Assign route then switched the beneficiaries without re-allocating, so a One per Member line
// (a Registration Fee) stayed on the owner. Integration: the real routers against MySQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let owner: number;
let test1: number;
let test2: number;
let registrationId: number; // one-off, Individual, One per Member
let towelId: number; // one-off, Individual
let ptId: number; // session, Individual
let boxId: number; // one-off, Shared
let soloPlan: number; // Individual (1 member)
let familyPlan: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);
const as = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `pipb-${uniq()}@test.com`]);
  return Number(insertId);
}

async function product(name: string, type: string, sharing: 'individual' | 'shared', onePerMember = 0): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system,
       sharing_type, one_per_member, units, created_by)
     VALUES (?, ?, ?, 15, 'EUR', 'once', 'active', 'public', 0, ?, ?, ?, 'test')`,
    [gymId, name, type, sharing, onePerMember, type === 'sessions' ? 4 : null]);
  return Number(insertId);
}

async function plan(limit: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', ?)`, [gymId, `Plan ${uniq()}`, limit]);
  const id = Number(insertId);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, id]);
  await db.query(
    `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
     VALUES (?, ?, ?, 1, 1), (?, ?, ?, 1, 0), (?, ?, ?, 1, 0)`,
    [gymId, id, registrationId, gymId, id, towelId, gymId, id, boxId]);
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, mandatory)
     VALUES (?, ?, ?, 1, 0)`, [gymId, id, ptId]);
  return id;
}

async function assign(planId: number, beneficiaries: number[]): Promise<number> {
  // #4434: a plan assigned while the owner's cart holds one joins that cart beside it; each test here
  // starts from no open cart, so the previous test's Draft is discarded first.
  const cfg = await as(request.get(`/user-memberships/member/${owner}/configuration`));
  for (const p of (cfg.body.plans ?? []) as any[]) {
    if (p.status === 'in_cart' && !p.added_to_cart) await as(request.delete(`/user-memberships/${p.id}/draft`));
  }
  const res = await as(request.post(`/membership-plans/${planId}/assign`)).send({
    owner_member_id: owner, beneficiary_member_ids: beneficiaries, starts_at: today(), promotion_ids: [],
  });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

/** The member ids each Product's units go to, across its lines (null for a Shared Product). */
async function unitsOf(umId: number, section: 'oneoff' | 'session', productId: number): Promise<number[] | null> {
  const res = await as(request.get(`/user-memberships/${umId}/${section}-benefits`));
  expect(res.status).toBe(200);
  const lines = (res.body as any[]).filter((l) => l.product_id === productId);
  expect(lines.length).toBeGreaterThan(0);
  if (lines.every((l) => l.unit_assignees == null)) return null;
  return lines.flatMap((l) => (l.unit_assignees ?? []).map((m: any) => m.member_id)).sort((a, b) => a - b);
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Individual products beneficiaries gym');
  await createTestMembership(gymId, 'admin');
  owner = await member('Xavier Owner');
  test1 = await member('Test1');
  test2 = await member('Test2');
  await as(request.post(`/members/${owner}/family`)).send({});
  for (const kid of [test1, test2]) {
    expect((await as(request.post(`/members/${owner}/family/members`)).send({ member_id: kid })).status).toBeLessThan(300);
  }
  registrationId = await product(`Registration Fee ${uniq()}`, 'fee', 'individual', 1);
  towelId = await product(`Towel ${uniq()}`, 'fee', 'individual');
  ptId = await product(`Personal Training ${uniq()}`, 'sessions', 'individual');
  boxId = await product(`Family box ${uniq()}`, 'fee', 'shared');
  soloPlan = await plan('1');
  familyPlan = await plan('family');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Individual included Products follow the plan\'s members (#3682)', () => {
  it('assigns every Individual Product of a one-member plan to that member, not the family owner', async () => {
    const umId = await assign(soloPlan, [test1]);
    expect(await unitsOf(umId, 'oneoff', registrationId)).toEqual([test1]);
    expect(await unitsOf(umId, 'oneoff', towelId)).toEqual([test1]);
    expect(await unitsOf(umId, 'session', ptId)).toEqual([test1]);
    expect(await unitsOf(umId, 'oneoff', boxId)).toBeNull();
  });

  it('keeps those assignments through activation', async () => {
    const umId = await assign(soloPlan, [test1]);
    const act = await as(request.post(`/user-memberships/${umId}/activate`)).send({ confirm: true });
    expect(act.status).toBeLessThan(300);
    expect(await unitsOf(umId, 'oneoff', registrationId)).toEqual([test1]);
    expect(await unitsOf(umId, 'oneoff', towelId)).toEqual([test1]);
    expect(await unitsOf(umId, 'session', ptId)).toEqual([test1]);
  });

  it('distributes among the selected members only and refuses a member the plan does not cover', async () => {
    const umId = await assign(familyPlan, [test1, test2]);
    // One per Member: one unit per covered member, none for the owner.
    expect(await unitsOf(umId, 'oneoff', registrationId)).toEqual([test1, test2].sort((a, b) => a - b));

    const options = await as(request.get(`/user-memberships/${umId}/benefit-assignees`));
    expect(options.status).toBe(200);
    expect(options.body.eligible.map((m: any) => m.member_id).sort()).toEqual([test1, test2].sort());

    // #3750: an ordinary Individual Product is its quantity (1) for every covered member, never the owner.
    expect(await unitsOf(umId, 'oneoff', towelId)).toEqual([test1, test2].sort((a, b) => a - b));
    expect(await unitsOf(umId, 'session', ptId)).toEqual([test1, test2].sort((a, b) => a - b));
    expect(await unitsOf(umId, 'oneoff', boxId)).toBeNull();
  });

  it('moves the Draft\'s Individual lines when the selected member changes', async () => {
    const umId = await assign(soloPlan, [test1]);
    // Split the Towel onto Test1 by addressing that member's line.
    const write = await as(request.put(`/user-memberships/${umId}/oneoff-benefits`)).send({ items: [
      { product_id: registrationId, quantity: 1 },
      { product_id: towelId, assigned_member_id: test1, quantity: 1 },
      { product_id: boxId, quantity: 1 },
    ] });
    expect(write.status).toBe(200);
    const change = await as(request.put(`/user-memberships/${umId}/beneficiaries`))
      .send({ beneficiary_member_ids: [test2] });
    expect(change.status).toBe(200);
    expect(await unitsOf(umId, 'oneoff', registrationId)).toEqual([test2]);
    expect(await unitsOf(umId, 'oneoff', towelId)).toEqual([test2]);
    expect(await unitsOf(umId, 'session', ptId)).toEqual([test2]);
  });

  it('still gives the owner the units when the owner is the plan\'s member', async () => {
    const umId = await assign(soloPlan, [owner]);
    expect(await unitsOf(umId, 'oneoff', registrationId)).toEqual([owner]);
    expect(await unitsOf(umId, 'oneoff', towelId)).toEqual([owner]);
  });
});
