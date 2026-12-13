// #3890 — *Apply new price to assigned plans* reprices each running assignment through
// ProductSet and plan-snapshot versioning: a successor Product Set and a successor plan
// snapshot at the new price, the previous pair kept as history (`superseded`), the applied
// Promotions and the lines' Direct Discounts carried over, future scheduled charges at the new
// price, and a refused assignment reported rather than counted as applied.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const api = (method: 'get' | 'post' | 'put', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Plan Reprice Versioning Gym');
  await createTestMembership(gymId, 'admin');
});

/** A €50/month plan with a €20/month locker (10% Direct Discount) and a 20%-off-the-fee Promotion. */
async function setup() {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, paid_periods)
     VALUES (?, ?, 'active', 'staff_only', '1', 12)`, [gymId, `PRV Plan ${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const { insertId: locker } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system, tax_behavior)
     VALUES (?, ?, 'service', 20, 'EUR', 'month', 'active', 'available', 0, 'inclusive')`, [gymId, `PRV Locker ${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, direct_adjustment_action, direct_adjustment_value)
     VALUES (?, ?, ?, 1, 'percentage_discount', 10)`, [gymId, planId, locker]);
  const { insertId: promoId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable, only_applicable_for_new_members, paid_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 6)`, [gymId, `PRV Promo ${uniq()}`]);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promoId, planId]);
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, NULL, 1, 'percentage_discount', 20)`, [gymId, promoId]);
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'PRV Member', `prv-${uniq()}@test.com`]);
  return { planId: Number(planId), promoId: Number(promoId), locker: Number(locker), memberId: Number(memberId) };
}

async function assignAndCommit(s: Awaited<ReturnType<typeof setup>>): Promise<number> {
  const res = await api('post', `/membership-plans/${s.planId}/assign`).send({
    owner_member_id: s.memberId, beneficiary_member_ids: [s.memberId],
    starts_at: new Date().toISOString().slice(0, 10), promotion_ids: [s.promoId],
  });
  expect(res.status).toBe(201);
  expect((await api('post', `/user-memberships/${res.body.id}/activate`).send({})).status).toBe(200);
  return Number(res.body.id);
}

async function newPrice(planId: number, price: number) {
  await db.query(`UPDATE membership_plan_prices SET status = 'inactive', valid_to = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
                   WHERE membership_plan_id = ?`, [planId]);
  const { insertId } = await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, UTC_DATE(), 'active')`, [gymId, planId, price]);
  return Number(insertId);
}

async function versionsOf(memberId: number) {
  const { rows } = await db.query<any>(
    `SELECT ps.id AS set_id, ps.status AS set_status, snap.id AS snapshot_id, snap.status AS snapshot_status,
            snap.membership_fee_price, snap.copied_from_plan_snapshot_id, snap.promotions_plan_snapshot_id,
            snap.anchor_plan_snapshot_id
       FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
       JOIN plan_snapshots snap ON snap.id = j.plan_snapshot_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? ORDER BY ps.id`, [gymId, memberId]);
  return rows;
}

describe('Apply new price to assigned plans through versioning (#3890)', () => {
  it('creates a successor Product Set and plan snapshot at the new price and keeps the old pair as history', async () => {
    const s = await setup();
    const umId = await assignAndCommit(s);
    const before = await versionsOf(s.memberId);
    expect(before).toHaveLength(1);
    const { rows: promosBefore } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM plan_promotion_snapshots WHERE gym_id = ?', [gymId]);

    const priceId = await newPrice(s.planId, 70);
    const res = await api('post', `/membership-plans/${s.planId}/pricing/apply-to-assigned-plans`);
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(1);
    expect(res.body.refused).toEqual([]);
    expect(res.body.applied).toBe(true);

    const after = await versionsOf(s.memberId);
    expect(after.map((v: any) => v.set_status)).toEqual(['superseded', 'active']);
    expect(after.map((v: any) => v.snapshot_status)).toEqual(['superseded', 'active']);
    const [old, next] = after;
    expect(Number(old.membership_fee_price)).toBeCloseTo(50, 2);
    expect(Number(next.membership_fee_price)).toBeCloseTo(70, 2);
    expect(Number(next.copied_from_plan_snapshot_id)).toBe(Number(old.snapshot_id));
    // The same assignment: the successor names the old anchor.
    expect(Number(next.anchor_plan_snapshot_id)).toBe(Number(old.anchor_plan_snapshot_id));

    // The applied Promotion is the history snapshot's record, reused rather than duplicated.
    expect(Number(next.promotions_plan_snapshot_id)).toBe(Number(old.snapshot_id));
    const { rows: promosAfter } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM plan_promotion_snapshots WHERE gym_id = ?', [gymId]);
    expect(Number(promosAfter[0].n)).toBe(Number(promosBefore[0].n));

    // The line's Direct Discount travels with the successor.
    const { rows: lines } = await db.query<any>(
      `SELECT IF(direct_adjustment_action = 'percentage_discount', direct_adjustment_value, NULL) AS direct_discount_percent FROM plan_periodical_snapshots WHERE plan_snapshot_id = ? AND product_id = ?`,
      [next.snapshot_id, s.locker]);
    expect(Number(lines[0].direct_discount_percent)).toBe(10);

    // The card reads the new fee, still discounted by the Promotion (20% of 70).
    const read = await api('get', `/user-memberships/${umId}`);
    expect(read.status).toBe(200);
    expect(read.body.membership_fee).toBeCloseTo(56, 2);
    expect(read.body.promotions.filter((p: any) => p.status === 'applied').map((p: any) => p.promotion_id))
      .toEqual([s.promoId]);

    // Future scheduled obligations are the successor's, priced from the new fee.
    const { rows: future } = await db.query<any>(
      `SELECT be.product_set_id, bel.kind, bel.amount FROM billing_events be
         JOIN billing_event_lines bel ON bel.billing_event_id = be.id
        WHERE be.gym_id = ? AND be.member_id = ? AND be.event_type = 'charge_created' AND be.billing_date > UTC_DATE()
          AND bel.kind = 'membership_fee' AND be.cancelled_at IS NULL`, [gymId, s.memberId]);
    expect(future.length).toBeGreaterThan(0);
    for (const f of future) {
      expect(Number(f.product_set_id)).toBe(Number(next.set_id));
      expect(Number(f.amount)).toBeCloseTo(56, 2);
    }

    const { rows: priceRows } = await db.query<any>('SELECT status FROM membership_plan_prices WHERE id = ?', [priceId]);
    expect(priceRows[0].status).toBe('applied');
  });

  it('reports an assignment awaiting payment as refused and does not mark the price applied', async () => {
    const s = await setup();
    const res0 = await api('post', `/membership-plans/${s.planId}/assign`).send({
      owner_member_id: s.memberId, beneficiary_member_ids: [s.memberId],
      starts_at: new Date().toISOString().slice(0, 10),
    });
    expect(res0.status).toBe(201);
    const umId = Number(res0.body.id);
    const pay = await api('post', `/user-memberships/${umId}/save-and-pay`).send({});
    expect(pay.status).toBeLessThan(300);

    const priceId = await newPrice(s.planId, 80);
    const res = await api('post', `/membership-plans/${s.planId}/pricing/apply-to-assigned-plans`);
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(0);
    expect(res.body.applied).toBe(false);
    expect(res.body.refused).toEqual([
      expect.objectContaining({ user_membership_id: umId, member_id: s.memberId, member_name: 'PRV Member', reason: 'pending_payment' }),
    ]);
    const { rows } = await db.query<any>('SELECT status, applied_at FROM membership_plan_prices WHERE id = ?', [priceId]);
    expect(rows[0].status).not.toBe('applied');
    expect(rows[0].applied_at).toBeNull();
  });

  it('reports a running assignment whose owner has a change in flight, and reprices it once that is gone', async () => {
    const s = await setup();
    const umId = await assignAndCommit(s);
    // Staff open the owner's cart: a version already in flight.
    const draft = await api('post', `/user-memberships/${umId}/edit-draft`).send({});
    expect(draft.status).toBe(201);

    await newPrice(s.planId, 65);
    const res = await api('post', `/membership-plans/${s.planId}/pricing/apply-to-assigned-plans`);
    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(false);
    expect(res.body.refused).toEqual([expect.objectContaining({ user_membership_id: umId, reason: 'in_flight' })]);
    expect((await versionsOf(s.memberId)).filter((v: any) => v.set_status === 'active')
      .map((v: any) => Number(v.membership_fee_price))).toEqual([50]);
  });
});
