// #4206 stage 3 — Merchandise a Membership Plan includes is granted when the plan becomes the
// member's, one delivery instance per member a line names; Deliver and Close Delivery work on it as
// on a bought one; cancelling the plan ends the open ones; a repeated activation grants nothing more.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { grantPlanMerchandise } from '../api/plan-merchandise-grants';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestFamily,
  createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const staff = (method: 'post' | 'get' | 'put' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, `Plan Merch ${uniq()}`, `plan-merch-${uniq()}@t.com`]);
  return Number(insertId);
}

async function product(type: string, sharing: 'individual' | 'shared' = 'individual'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior, sharing_type)
     VALUES (?, ?, ?, 'once', 'active', 'public', 'EUR', '10.00', 'inclusive', ?)`,
    [gymId, `${type}-${uniq()}`, type, sharing]);
  return Number(insertId);
}

/** A free plan (no price) including each Product at its quantity. */
async function plan(lines: Array<[number, number]>, memberLimit = '1'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', ?)`, [gymId, `Merch Plan ${uniq()}`, memberLimit]);
  for (const [productId, qty] of lines) {
    await db.query(
      `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, ?, 1)`,
      [gymId, insertId, productId, qty]);
  }
  return Number(insertId);
}

const grantsOf = async (umId: number) =>
  (await staff('get', `/plan-merchandise?user_membership_id=${umId}`)).body.grants as any[];

beforeAll(async () => {
  gymId = await createTestGym('Plan Merchandise Gym');
  otherGymId = await createTestGym('Plan Merchandise Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Merchandise a plan includes (#4206 stage 3)', () => {
  it('is granted when the plan becomes active — Pending, its quantity, on Home — and never for other types', async () => {
    const m = await member();
    const shirt = await product('merchandise');
    const other = await product('other');
    const umId = await createTestDraftAssignment(gymId, m, await plan([[shirt, 2], [other, 1]]));
    expect(await grantsOf(umId)).toEqual([]);
    await activateTestAssignment(gymId, umId);

    const grants = await grantsOf(umId);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      member_id: m, product_id: shirt, delivery_status: 'pending',
      purchased_quantity: 2, delivered_quantity: 0, remaining_quantity: 2, user_membership_id: umId,
    });
    const home = await staff('get', '/dashboard/home');
    expect(home.body.plan_merchandise_deliveries.find((r: any) => r.id === grants[0].id))
      .toMatchObject({ origin: 'plan', member_id: m, plan_owner_member_id: m, product_id: shirt });

    // A repeated activation (the same set) grants nothing more.
    const { rows } = await db.query<{ id: number }>(
      "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, m]);
    const again = await db.transaction((tx) => grantPlanMerchandise(tx, gymId, Number(rows[0].id), 'Test'));
    expect(again).toBe(0);
    expect(await grantsOf(umId)).toHaveLength(1);
  });

  it('grants each beneficiary of an Individual line their own instance', async () => {
    const owner = await member();
    const child = await member();
    await createTestFamily(gymId, owner, [child]);
    const shirt = await product('merchandise');
    const umId = await createTestDraftAssignment(gymId, owner, await plan([[shirt, 1]], '2'));
    const set = await staff('put', `/user-memberships/${umId}/beneficiaries`)
      .send({ beneficiary_member_ids: [owner, child] });
    expect(set.status).toBeLessThan(300);
    await activateTestAssignment(gymId, umId);

    const grants = await grantsOf(umId);
    expect(grants.map((g) => g.member_id).sort()).toEqual([owner, child].sort());
    expect(grants.every((g) => g.purchased_quantity === 1 && g.delivery_status === 'pending')).toBe(true);
  });

  it('Deliver and Close Delivery act on one grant, refusing stale submissions and other gyms', async () => {
    const m = await member();
    const shirt = await product('merchandise');
    const umId = await createTestDraftAssignment(gymId, m, await plan([[shirt, 3]]));
    await activateTestAssignment(gymId, umId);
    const [grant] = await grantsOf(umId);

    expect((await staff('post', `/plan-merchandise/${grant.id}/deliveries`, otherGymId)
      .send({ mode: 'complete', expected_delivered_quantity: 0 })).status).toBe(404);
    expect((await staff('get', `/plan-merchandise/${grant.id}/deliveries`, otherGymId)).status).toBe(404);

    const partial = await staff('post', `/plan-merchandise/${grant.id}/deliveries`)
      .send({ mode: 'partial', quantity: 1, expected_delivered_quantity: 0 });
    expect(partial.status).toBe(201);
    expect(partial.body).toMatchObject({ delivery_status: 'partially_delivered', delivered_quantity: 1, remaining_quantity: 2 });

    const stale = await staff('post', `/plan-merchandise/${grant.id}/deliveries`)
      .send({ mode: 'partial', quantity: 1, expected_delivered_quantity: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('delivery_changed');

    const close = await staff('post', `/plan-merchandise/${grant.id}/delivery/close`).send({ expected_delivered_quantity: 1 });
    expect(close.status).toBe(200);
    expect(close.body.delivery_status).toBe('closed');

    const history = await staff('get', `/plan-merchandise/${grant.id}/deliveries`);
    expect(history.body.entries.map((e: any) => e.entry_type)).toEqual(['delivery', 'closure']);
    expect(history.body.entries[1].undelivered_quantity).toBe(2);
    expect((await staff('post', `/plan-merchandise/${grant.id}/deliveries`)
      .send({ mode: 'complete', expected_delivered_quantity: 1 })).body.code).toBe('delivery_not_open');
    const home = await staff('get', '/dashboard/home');
    expect(home.body.plan_merchandise_deliveries.some((r: any) => r.id === grant.id)).toBe(false);
  });

  it('cancelling the plan cancels an undelivered grant and closes a partly delivered one', async () => {
    const m = await member();
    const shirt = await product('merchandise');
    const bottle = await product('merchandise');
    const umId = await createTestDraftAssignment(gymId, m, await plan([[shirt, 2], [bottle, 1]]));
    await activateTestAssignment(gymId, umId);
    const grants = await grantsOf(umId);
    const shirtGrant = grants.find((g) => g.product_id === shirt);
    expect((await staff('post', `/plan-merchandise/${shirtGrant.id}/deliveries`)
      .send({ mode: 'partial', quantity: 1, expected_delivered_quantity: 0 })).status).toBe(201);

    const cancel = await staff('delete', `/user-memberships/${umId}`);
    expect(cancel.status).toBeLessThan(300);

    const after = await grantsOf(umId);
    expect(after.find((g) => g.product_id === shirt)).toMatchObject({ delivery_status: 'closed', delivered_quantity: 1 });
    expect(after.find((g) => g.product_id === bottle)).toMatchObject({ delivery_status: 'canceled', delivered_quantity: 0 });
    const history = await staff('get', `/plan-merchandise/${shirtGrant.id}/deliveries`);
    expect(history.body.entries.map((e: any) => e.entry_type)).toEqual(['delivery', 'closure']);
  });

  it('follows the plan onto the new assignment an edit opens, with its history, instead of granting again', async () => {
    const m = await member();
    const shirt = await product('merchandise');
    const umId = await createTestDraftAssignment(gymId, m, await plan([[shirt, 2]]));
    await activateTestAssignment(gymId, umId);
    const [grant] = await grantsOf(umId);
    expect((await staff('post', `/plan-merchandise/${grant.id}/deliveries`)
      .send({ mode: 'partial', quantity: 1, expected_delivered_quantity: 0 })).status).toBe(201);

    const edit = await staff('post', `/user-memberships/${umId}/edit-draft`);
    expect(edit.status).toBe(201);
    const newUm = Number(edit.body.id);
    expect(newUm).not.toBe(umId);
    await activateTestAssignment(gymId, newUm);

    expect(await grantsOf(umId)).toEqual([]);
    const moved = await grantsOf(newUm);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ id: grant.id, delivery_status: 'partially_delivered', delivered_quantity: 1 });
  });

  it('requires a user_membership_id to list', async () => {
    expect((await staff('get', '/plan-merchandise')).status).toBe(400);
  });
});

describe('Merchandise a Promotion applied to the plan grants (#4206 stage 5)', () => {
  /** A free-period Promotion targeting the plan, granting each Product at its quantity. */
  async function promotion(planId: number, grants: Array<[number, number]>): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO promotions
         (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
          only_applicable_for_new_members, free_months, paid_months, bonus_months)
       VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 1, 0, 0)`,
      [gymId, `Merch Promo ${uniq()}`]);
    await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
      [gymId, insertId, planId]);
    for (const [productId, qty] of grants) {
      await db.query(
        `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`) VALUES (?, ?, ?, ?, 'waive')`,
        [gymId, insertId, productId, qty]);
    }
    return Number(insertId);
  }

  it('grants a Merchandise item only the Promotion gives — to the plan\'s owner, as its own instance', async () => {
    const m = await member();
    const shirt = await product('merchandise');
    const cap = await product('merchandise');
    const other = await product('other');
    const planId = await plan([[shirt, 1]]);
    // The Promotion also grants the plan's own shirt: that stays the plan line's single grant.
    const promoId = await promotion(planId, [[cap, 2], [shirt, 1], [other, 1]]);
    const umId = await createTestDraftAssignment(gymId, m, planId);
    const applied = await staff('post', `/user-memberships/${umId}/promotions`).send({ promotion_id: promoId });
    expect(applied.status).toBeLessThan(300);
    await activateTestAssignment(gymId, umId);

    const grants = await grantsOf(umId);
    expect(grants).toHaveLength(2);
    expect(grants.find((g) => g.product_id === shirt)).toMatchObject({ grant_origin: 'plan', promotion_id: null });
    const capGrant = grants.find((g) => g.product_id === cap);
    expect(capGrant).toMatchObject({
      grant_origin: 'promotion', promotion_id: promoId, member_id: m,
      purchased_quantity: 2, delivery_status: 'pending',
    });
    expect(capGrant.promotion_name).toMatch(/^Merch Promo/);

    const home = await staff('get', '/dashboard/home');
    expect(home.body.plan_merchandise_deliveries.find((r: any) => r.id === capGrant.id))
      .toMatchObject({ grant_origin: 'promotion', plan_owner_member_id: m });

    // Idempotent: the set's activation run again grants nothing.
    const { rows } = await db.query<{ id: number }>(
      "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, m]);
    expect(await db.transaction((tx) => grantPlanMerchandise(tx, gymId, Number(rows[0].id), 'Test'))).toBe(0);

    // Deliver works on it, and cancelling the plan closes it like a plan line's.
    expect((await staff('post', `/plan-merchandise/${capGrant.id}/deliveries`)
      .send({ mode: 'partial', quantity: 1, expected_delivered_quantity: 0 })).status).toBe(201);
    expect((await staff('delete', `/user-memberships/${umId}`)).status).toBeLessThan(300);
    const after = await grantsOf(umId);
    expect(after.find((g) => g.product_id === cap)).toMatchObject({ delivery_status: 'closed', delivered_quantity: 1 });
    expect(after.find((g) => g.product_id === shirt)).toMatchObject({ delivery_status: 'canceled' });
  });

  it('follows the plan across an edit, with its Promotion, instead of granting again', async () => {
    const m = await member();
    const cap = await product('merchandise');
    const planId = await plan([]);
    const promoId = await promotion(planId, [[cap, 1]]);
    const umId = await createTestDraftAssignment(gymId, m, planId);
    expect((await staff('post', `/user-memberships/${umId}/promotions`).send({ promotion_id: promoId })).status).toBeLessThan(300);
    await activateTestAssignment(gymId, umId);
    const [grant] = await grantsOf(umId);
    expect(grant).toMatchObject({ grant_origin: 'promotion', product_id: cap });

    const edit = await staff('post', `/user-memberships/${umId}/edit-draft`);
    expect(edit.status).toBe(201);
    const newUm = Number(edit.body.id);
    await activateTestAssignment(gymId, newUm);
    const moved = await grantsOf(newUm);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ id: grant.id, grant_origin: 'promotion', promotion_id: promoId });
  });
});
