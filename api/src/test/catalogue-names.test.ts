// #4386 — Membership Plan and Product names read in the viewer's language on the
// read-only surfaces (here: the Members App's Add Plan catalogue and the Admin's
// Plans card), without touching the base name an editor submits back.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let planId: number;
let memberUser: string;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let planName: string;
let lockerName: string;
let towelName: string;

const h = (locale: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': locale });
function asMember() { vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUser } as any); }

beforeAll(async () => {
  gymId = await createTestGym('Catalogue Names Gym');
  await createTestMembership(gymId, 'admin');
  memberUser = `cn-member-${uniq()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'CN Member', `${memberUser}@test.com`, memberUser]);
  await createTestMembership(gymId, 'member', memberUser);

  planName = `Unlimited ${uniq()}`;
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, planName]);
  planId = insertId;
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_translations (membership_plan_id, locale, name) VALUES (?, ?, ?)',
    [planId, 'es', `Ilimitado ${planName}`]);

  const product = async (name: string) => (await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', 10, 'inclusive')`, [gymId, name])).insertId;
  lockerName = `Locker ${uniq()}`;
  towelName = `Towel ${uniq()}`;
  const lockerId = await product(lockerName);
  const towelId = await product(towelName);
  await db.query('INSERT INTO product_translations (product_id, locale, name) VALUES (?, ?, ?)', [lockerId, 'es', `Taquilla ${lockerName}`]);
  await db.query('INSERT INTO product_translations (product_id, locale, name) VALUES (?, ?, ?)', [towelId, 'ca', `Tovallola ${towelName}`]);
  for (const id of [lockerId, towelId]) {
    await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
                    VALUES (?, ?, ?, 1, 1)`, [gymId, planId, id]);
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Members App Add Plan catalogue', () => {
  it('names the plan and its Products in the profile language, English where none is translated', async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h('es'));
    expect(res.status).toBe(200);
    const plan = (res.body.plans ?? res.body).find((p: any) => Number(p.id) === planId);
    expect(plan.name).toBe(`Ilimitado ${planName}`);
    const names = plan.benefits.map((b: any) => b.product_name).sort();
    expect(names).toEqual([`Taquilla ${lockerName}`, towelName].sort());
  });

  it('uses the other supported language the viewer reads in', async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h('ca'));
    const plan = (res.body.plans ?? res.body).find((p: any) => Number(p.id) === planId);
    expect(plan.name).toBe(planName);
    expect(plan.benefits.map((b: any) => b.product_name)).toContain(`Tovallola ${towelName}`);
  });
});

describe('Admin Plans card', () => {
  it('localizes the benefit Products and keeps the plan base name the editor submits', async () => {
    const res = await request.get(`/membership-plans/${planId}`).set(h('es'));
    expect(res.status).toBe(200);
    expect(res.body.name).toBe(planName);
    expect(res.body.display_name).toBe(`Ilimitado ${planName}`);
    expect(res.body.oneoff_benefits.map((b: any) => b.product_name)).toContain(`Taquilla ${lockerName}`);
  });
});
