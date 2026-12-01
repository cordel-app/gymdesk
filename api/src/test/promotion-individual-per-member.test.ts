// #3752 — a Promotion follows its Products' Sharing Type. Its benefit sections report each
// Product's Sharing Type, and a Promotion applied to a Membership Plan grants an Individual
// Product's units to every covered member (each member's line takes the grant whole) while a
// Family/Shared Product's grant is spent once for the family. Integration: the real routers
// against MySQL; the engine's combinations are in `plan-line-per-member.unit.test.ts`.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let planId: number;
let lockerId: number; // Individual one-off
let boxId: number; // Shared one-off
let promotionId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);
const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `pipm-${uniq()}@test.com`]);
  return Number(insertId);
}

async function product(name: string, sharing: 'individual' | 'shared'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system, sharing_type, created_by)
     VALUES (?, ?, 'service', 20, 'EUR', 'once', 'active', 'public', 0, ?, 'test')`, [gymId, name, sharing]);
  return Number(insertId);
}

/** A Duo Draft: the owner and their partner, both covered. */
async function duoDraft(): Promise<{ umId: number; owner: number; partner: number }> {
  const owner = await member(`Owner ${uniq()}`);
  const partner = await member(`Partner ${uniq()}`);
  await as(request.post(`/members/${owner}/family`)).send({});
  expect((await as(request.post(`/members/${owner}/family/members`)).send({ member_id: partner })).status).toBeLessThan(300);
  const res = await as(request.post('/user-memberships')).send({ member_id: owner, membership_plan_id: planId, starts_at: today() });
  expect(res.status).toBe(201);
  const umId = Number(res.body.id);
  expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);
  return { umId, owner, partner };
}

beforeAll(async () => {
  gymId = await createTestGym('Promotion per member gym');
  otherGymId = await createTestGym('Promotion per member other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  lockerId = await product(`Locker ${uniq()}`, 'individual');
  boxId = await product(`Box ${uniq()}`, 'shared');
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 'family')`, [gymId, `Duo ${uniq()}`]);
  planId = Number(insertId);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  // Each covered member holds 2 lockers; the family holds 2 boxes.
  await db.query(
    `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
     VALUES (?, ?, ?, 2, 0), (?, ?, ?, 2, 0)`,
    [gymId, planId, lockerId, gymId, planId, boxId]);

  const promo = await db.query(
    `INSERT INTO promotions
       (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 0, 6, 0)`, [gymId, `Welcome ${uniq()}`]);
  promotionId = Number(promo.insertId);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promotionId, planId]);
  // One unit of each Product waived.
  await db.query(
    `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`)
     VALUES (?, ?, ?, 1, 'waive', NULL), (?, ?, ?, 1, 'waive', NULL)`,
    [gymId, promotionId, lockerId, gymId, promotionId, boxId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('A Promotion follows its Products\' Sharing Type (#3752)', () => {
  it('reports each granted Product\'s Sharing Type on the benefit section', async () => {
    const res = await as(request.get(`/promotions/${promotionId}/oneoff-benefits`));
    expect(res.status).toBe(200);
    const byProduct = new Map(res.body.map((r: any) => [r.product_id, r.product_sharing_type]));
    expect(byProduct.get(lockerId)).toBe('individual');
    expect(byProduct.get(boxId)).toBe('shared');
  });

  it('grants an Individual Product\'s units to every covered member and a Shared one once', async () => {
    const { umId, owner, partner } = await duoDraft();
    const stored = await as(request.get(`/user-memberships/${umId}/oneoff-benefits`));
    expect(stored.body.filter((l: any) => l.product_id === lockerId).map((l: any) => l.assigned_member_id)
      .sort((a: number, b: number) => a - b)).toEqual([owner, partner].sort((a, b) => a - b));
    const applied = await as(request.post(`/user-memberships/${umId}/promotions`)).send({ promotion_id: promotionId });
    expect(applied.status).toBeLessThan(300);

    const sim = await as(request.get(`/user-memberships/${umId}/billing-event-simulation`));
    expect(sim.status).toBe(200);
    const lines = sim.body.dates.flatMap((g: any) => g.lines);
    const lockers = lines.filter((l: any) => l.product_id === lockerId);
    // One line per covered member, each with 1 of its 2 lockers waived: €20 each (the pooled
    // grant of #2657 waived the owner's unit only and charged the partner €40).
    expect(lockers).toHaveLength(2);
    for (const l of lockers) {
      expect(l.quantity).toBe(2);
      expect(l.actual_charge).toBe(20);
    }
    // The family's boxes: one line, 1 of 2 waived once.
    const boxes = lines.filter((l: any) => l.product_id === boxId);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].quantity).toBe(2);
    expect(boxes[0].actual_charge).toBe(20);
  });

  it('shows another gym none of its grants', async () => {
    const res = await as(request.get(`/promotions/${promotionId}/oneoff-benefits`), otherGymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
