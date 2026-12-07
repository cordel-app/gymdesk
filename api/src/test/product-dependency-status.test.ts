// #4033 — deleting a Product marks the live Plans that configure it Inactive and
// deactivates the Active Promotions that do; activating a Plan or a Promotion is
// refused while a Product it configures is Inactive or Deleted.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const auth = (gymId: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

async function product(gymId: string, name: string, status = 'active'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, status, created_at) VALUES (?, ?, 'fee', ?, UTC_TIMESTAMP())`,
    [gymId, name, status],
  );
  return Number(insertId);
}

async function plan(gymId: string, name: string, status: string, productIds: number[]): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, ?, 'staff_only')`,
    [gymId, name, status],
  );
  for (const p of productIds) {
    await db.query(
      'INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id) VALUES (?, ?, ?)',
      [gymId, insertId, p],
    );
  }
  return Number(insertId);
}

async function promotion(gymId: string, name: string, status: string, productIds: number[]): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, lifecycle_status, starts_at, ends_at)
     VALUES (?, ?, ?, UTC_TIMESTAMP() - INTERVAL 1 DAY, UTC_TIMESTAMP() + INTERVAL 30 DAY)`,
    [gymId, name, status],
  );
  for (const p of productIds) {
    await db.query(
      'INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id) VALUES (?, ?, ?)',
      [gymId, insertId, p],
    );
  }
  return Number(insertId);
}

async function planStatus(id: number) {
  const { rows } = await db.query<any>('SELECT lifecycle_status, enrollment_status FROM membership_plans WHERE id = ?', [id]);
  return rows[0];
}
async function promoStatus(id: number): Promise<string> {
  const { rows } = await db.query<any>('SELECT lifecycle_status FROM promotions WHERE id = ?', [id]);
  return rows[0].lifecycle_status;
}

describe('Deleting a Product deactivates what configures it (#4033)', () => {
  let gymId: string;
  let otherGym: string;

  beforeAll(async () => {
    gymId = await createTestGym('Product Dependency Gym');
    await createTestMembership(gymId, 'admin');
    otherGym = await createTestGym('Product Dependency Other Gym');
    await createTestMembership(otherGym, 'admin');
  });

  it('reports each referencing Plan and Promotion with its status', async () => {
    const p = await product(gymId, 'Towel');
    const activePlan = await plan(gymId, 'Towel Plan', 'active', [p]);
    const inactivePromo = await promotion(gymId, 'Old Towel Promo', 'inactive', [p]);
    const res = await request.get(`/products/${p}/references`).set(auth(gymId));
    expect(res.status).toBe(200);
    expect(res.body.references).toEqual([
      { kind: 'membership_plan', id: activePlan, name: 'Towel Plan', status: 'active' },
      { kind: 'promotion', id: inactivePromo, name: 'Old Towel Promo', status: 'inactive' },
    ]);
  });

  it('marks the live Plans Inactive and deactivates only the Active Promotions', async () => {
    const p = await product(gymId, 'Locker');
    const other = await product(gymId, 'Sauna');
    const activePlan = await plan(gymId, 'Locker Plan', 'active', [p]);
    await db.query("UPDATE membership_plans SET enrollment_status = 'public' WHERE id = ?", [activePlan]);
    const pausedPlan = await plan(gymId, 'Locker Paused Plan', 'paused', [p]);
    const unrelatedPlan = await plan(gymId, 'Sauna Plan', 'active', [other]);
    const activePromo = await promotion(gymId, 'Locker Promo', 'active', [p]);
    const expiredPromo = await promotion(gymId, 'Locker Expired Promo', 'expired', [p]);
    const unrelatedPromo = await promotion(gymId, 'Sauna Promo', 'active', [other]);
    // Another gym's rows naming the same id are never touched.
    const foreignPlan = await plan(otherGym, 'Foreign Plan', 'active', []);
    await db.query(
      'INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id) VALUES (?, ?, ?)',
      [otherGym, foreignPlan, p],
    );

    const res = await request.delete(`/products/${p}`).set(auth(gymId));
    expect(res.status).toBe(204);

    expect(await planStatus(activePlan)).toEqual({ lifecycle_status: 'inactive', enrollment_status: 'staff_only' });
    expect((await planStatus(pausedPlan)).lifecycle_status).toBe('inactive');
    expect((await planStatus(unrelatedPlan)).lifecycle_status).toBe('active');
    expect((await planStatus(foreignPlan)).lifecycle_status).toBe('active');
    expect(await promoStatus(activePromo)).toBe('inactive');
    expect(await promoStatus(expiredPromo)).toBe('expired');
    expect(await promoStatus(unrelatedPromo)).toBe('active');

    const { rows } = await db.query<any>('SELECT deleted_at FROM products WHERE id = ?', [p]);
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('changes nothing when the delete is refused', async () => {
    const p = await product(gymId, 'Kept Locker');
    const activePlan = await plan(gymId, 'Kept Plan', 'active', [p]);
    const activePromo = await promotion(gymId, 'Kept Promo', 'active', [p]);
    expect((await request.delete(`/products/${p}`).set(auth(otherGym))).status).toBe(404);
    expect((await planStatus(activePlan)).lifecycle_status).toBe('active');
    expect(await promoStatus(activePromo)).toBe('active');
  });
});

describe('Activating a Plan or a Promotion validates its Products (#4033)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Product Activation Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('refuses a Plan with an Inactive or Deleted Product and leaves its status', async () => {
    const live = await product(gymId, 'Live Item');
    const off = await product(gymId, 'Off Item', 'inactive');
    const gone = await product(gymId, 'Gone Item');
    await db.query('UPDATE products SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [gone]);
    const planId = await plan(gymId, 'Blocked Plan', 'inactive', [live, off, gone]);

    const res = await request.put(`/membership-plans/${planId}`).set(auth(gymId)).send({ lifecycle_status: 'active' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('inactive_products');
    expect(res.body.products).toEqual([
      { id: gone, name: 'Gone Item', status: 'deleted' },
      { id: off, name: 'Off Item', status: 'inactive' },
    ]);
    expect((await planStatus(planId)).lifecycle_status).toBe('inactive');
  });

  it('activates a Plan whose Products are all Active, and lets an Active Plan be saved', async () => {
    const live = await product(gymId, 'Fine Item');
    const planId = await plan(gymId, 'Fine Plan', 'inactive', [live]);
    const res = await request.put(`/membership-plans/${planId}`).set(auth(gymId)).send({ lifecycle_status: 'active' });
    expect(res.status).toBe(200);
    expect((await planStatus(planId)).lifecycle_status).toBe('active');

    // Already Active: not an activation, so an inactive Product does not block an edit.
    await db.query("UPDATE products SET status = 'inactive' WHERE id = ?", [live]);
    const edit = await request.put(`/membership-plans/${planId}`).set(auth(gymId))
      .send({ lifecycle_status: 'active', description: 'still active' });
    expect(edit.status).toBe(200);
  });

  it('refuses a Promotion with an Inactive or Deleted Product and leaves its status', async () => {
    const off = await product(gymId, 'Promo Off Item', 'inactive');
    const promoId = await promotion(gymId, 'Blocked Promo', 'inactive', [off]);
    const res = await request.put(`/promotions/${promoId}`).set(auth(gymId)).send({ lifecycle_status: 'active' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('inactive_products');
    expect(res.body.products).toEqual([{ id: off, name: 'Promo Off Item', status: 'inactive' }]);
    expect(await promoStatus(promoId)).toBe('inactive');
  });

  it('activates a Promotion whose Products are all Active', async () => {
    const live = await product(gymId, 'Promo Live Item');
    const promoId = await promotion(gymId, 'Fine Promo', 'inactive', [live]);
    const res = await request.put(`/promotions/${promoId}`).set(auth(gymId)).send({ lifecycle_status: 'active' });
    expect(res.status).toBe(200);
    expect(await promoStatus(promoId)).toBe('active');
  });
});
