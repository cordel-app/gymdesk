// #4329 — the Add Plan overview (`GET /me/membership-plans/:id/overview`):
//  §1 the Membership Fee reports the Pay Beforehand lump its first charge collects
//     (periods, per-period price, total), so the card can show it under the fee;
//  §2 a One per Member Product is one item per ticked beneficiary
//     (`beneficiary_member_ids`), "Already owned" at €0.00 only for the member who
//     holds it — one owner never makes it free for another.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, insertTestPurchase, request, TEST_AUTH_HEADER,
} from './helpers';

let gymId: string;
let otherGymId: string;
let userId: string;
let ownerId: number;
let partnerId: number;
let strangerId: number;
let lockerId: number;
let plainProductId: number;
let opmPlanId: number;
let prepaidPlanId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function plan(name: string, fee: number, extra: Record<string, number> = {}): Promise<number> {
  const cols = Object.keys(extra);
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit${cols.map((c) => `, ${c}`).join('')})
     VALUES (?, ?, 'active', 'public', 'family'${cols.map(() => ', ?').join('')})`,
    [gymId, `${name} ${uniq()}`, ...cols.map((c) => extra[c])]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, fee]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}

async function member(name: string, clerk: string | null = null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${uniq()}@test.com`, clerk]);
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym();
  otherGymId = await createTestGym();
  userId = `opm-ov-${uniq()}`;
  ownerId = await member('Owner Ana', userId);
  partnerId = await member('Partner Ben');
  strangerId = await member('Stranger Cy');
  await createTestFamily(gymId, ownerId, [partnerId]);
  await createTestMembership(gymId, 'member', userId);

  const p = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status,
                           is_system, one_per_member, sharing_type, created_by)
     VALUES (?, 'Locker OPM', 'fee', 15, 'EUR', 'once', 'active', 'public', 0, 1, 'individual', 'test')`, [gymId]);
  lockerId = p.insertId;
  const q = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system, created_by)
     VALUES (?, 'Towel', 'fee', 5, 'EUR', 'once', 'active', 'public', 0, 'test')`, [gymId]);
  plainProductId = q.insertId;

  opmPlanId = await plan('OPM plan', 30);
  for (const productId of [lockerId, plainProductId]) {
    await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, 1)`,
      [gymId, opmPlanId, productId]);
  }
  prepaidPlanId = await plan('Prepaid plan', 200, { paid_periods: 6, pay_beforehand_periods: 3 });

  // The partner already holds the Locker (an active one-time purchase); the owner does not.
  await insertTestPurchase(
    `INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency, amount, currency, created_by)
     VALUES (?, ?, ?, 'active', 'Locker OPM', 'fee', 'once', 15, 'EUR', 'test')`, [gymId, partnerId, lockerId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const h = (g = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': g });
const asMember = () => vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
const get = async (planId: number, query = '', g = gymId) => {
  asMember();
  return request.get(`/me/membership-plans/${planId}/overview${query}`).set(h(g));
};

describe('One per Member Products per beneficiary (#4329 §2)', () => {
  it('shows one item per ticked member, Already owned at €0.00 only for the member who holds it', async () => {
    const res = await get(opmPlanId, `?beneficiary_member_ids=${ownerId},${partnerId}`);
    expect(res.status).toBe(200);
    const lockers = res.body.overview.products.filter((p: any) => p.product_id === lockerId);
    expect(lockers).toHaveLength(2);
    const [mine, theirs] = lockers;
    expect(mine).toMatchObject({ member_id: ownerId, member_name: 'Owner Ana', already_owned: false, quantity: 1 });
    expect(mine.final_line_price_incl_tax).toBeGreaterThan(0);
    expect(theirs).toMatchObject({ member_id: partnerId, member_name: 'Partner Ben', already_owned: true,
      quantity: 1, final_price_incl_tax: 0, final_line_price_incl_tax: 0 });
    // A Product that is not One per Member stays one line, for no member.
    const towels = res.body.overview.products.filter((p: any) => p.product_id === plainProductId);
    expect(towels).toHaveLength(1);
    expect(towels[0].member_id).toBeUndefined();
  });

  it('keeps the price for a member who does not hold it', async () => {
    const res = await get(opmPlanId, `?beneficiary_member_ids=${ownerId}`);
    const lockers = res.body.overview.products.filter((p: any) => p.product_id === lockerId);
    expect(lockers).toHaveLength(1);
    expect(lockers[0]).toMatchObject({ member_id: ownerId, already_owned: false });
    expect(lockers[0].final_line_price_incl_tax).toBe(lockers[0].final_price_incl_tax);
  });

  it('quotes the member alone in the catalogue read', async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h());
    expect(res.status).toBe(200);
    const offer = (res.body.plans ?? res.body).find((p: any) => p.id === opmPlanId);
    const lockers = offer.overview.products.filter((p: any) => p.product_id === lockerId);
    expect(lockers.map((p: any) => p.member_id)).toEqual([ownerId]);
  });

  it('refuses a member outside the caller\'s family and a malformed list', async () => {
    expect((await get(opmPlanId, `?beneficiary_member_ids=${ownerId},${strangerId}`)).status).toBe(400);
    expect((await get(opmPlanId, '?beneficiary_member_ids=abc')).status).toBe(400);
    expect((await get(opmPlanId, `?beneficiary_member_ids=${ownerId}&beneficiaries=2`)).status).toBe(400);
  });

  it('is tenant-scoped: the plan is not found in another gym', async () => {
    await createTestMembership(otherGymId, 'member', userId);
    expect((await get(opmPlanId, `?beneficiary_member_ids=${ownerId}`, otherGymId)).status).toBe(404);
  });
});

describe('Membership Fee prepayment (#4329 §1)', () => {
  it('reports the Pre-paid Duration the first charge collects, with its per-period price and total', async () => {
    const res = await get(prepaidPlanId);
    expect(res.status).toBe(200);
    const pre = res.body.overview.membership_fee.prepayment;
    expect(pre).toMatchObject({ source: 'plan', periods: 3, total: 600, groups: [{ periods: 3, amount: 200 }] });
  });

  it('reports no prepayment for a plan that collects none', async () => {
    const res = await get(opmPlanId);
    expect(res.body.overview.membership_fee.prepayment).toBeNull();
  });
});
