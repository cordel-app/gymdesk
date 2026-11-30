// #3651 — assigning a Plan with a Plan Promotion that requires Products the Plan does not include.
//
// Unconfirmed, both staff assignment paths (`POST /membership-plans/:id/assign` and the cart's
// `POST /product-sets/:id/plans`) answer `409 promotion_requires_products` naming the Promotion and
// each missing Product, and create nothing. Confirmed (`confirm_required_products: true`), the
// missing lines are added to the plan snapshot (no duplicate of a line it holds, never an optional
// grant's Product) and the Promotion is applied, so its treatment reaches the initial billing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

function firstOfNextMonth(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

describe('Plan Promotions requiring Products the Plan does not include (#3651)', () => {
  let gymId: string;
  let otherGymId: string;
  let planId: number;
  let secondPlanId: number;
  let promotionId: number;
  let lockerId: number;
  let towelId: number;
  let bottleId: number;
  let presentId: number;
  let promoName: string;
  const staff = (method: 'get' | 'post', path: string, gym = gymId) =>
    (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  async function product(name: string, frequency: string, amount: number, status = 'active'): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
       VALUES (?, ?, 'service', ?, 'EUR', ?, ?, 'available', 0)`, [gymId, name, amount, frequency, status]);
    return Number(insertId);
  }

  async function plan(): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO membership_plans
         (gym_id, name, lifecycle_status, enrollment_status, member_limit, free_periods, paid_periods, bonus_periods)
       VALUES (?, ?, 'active', 'public', '1', 0, 12, 0)`, [gymId, `RPP-Plan-${uniq()}`]);
    await db.query(
      `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
       VALUES (?, ?, 40, '2025-01-01', 'active')`, [gymId, insertId]);
    await db.query(
      `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
       VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
    return Number(insertId);
  }

  async function member(): Promise<number> {
    const { insertId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Required Products Member', `rpp-${uniq()}@test.com`]);
    return Number(insertId);
  }

  async function promotion(name: string, plans: number[]): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO promotions
         (gym_id, name, lifecycle_status, stackable, only_applicable_for_new_members,
          starts_at, ends_at, free_months, paid_months, bonus_months, pay_beforehand_months)
       VALUES (?, ?, 'active', 1, 0, '2025-01-01', '2030-12-31', 0, 0, 0, 0)`, [gymId, name]);
    for (const p of plans) {
      await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
        [gymId, insertId, p]);
    }
    return Number(insertId);
  }

  const assign = (memberId: number, extra: Record<string, unknown> = {}, plan = planId) =>
    staff('post', `/membership-plans/${plan}/assign`).send({
      owner_member_id: memberId, beneficiary_member_ids: [memberId], starts_at: firstOfNextMonth(), ...extra,
    });

  async function setsOf(memberId: number): Promise<number[]> {
    const { rows } = await db.query<{ id: number }>(
      'SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? ORDER BY id', [gymId, memberId]);
    return rows.map((r) => Number(r.id));
  }

  /** Every line of a set's plan snapshots, by section, Product and quantity. */
  async function linesOf(setId: number): Promise<Array<{ section: string; product_id: number; quantity: number; mandatory: number }>> {
    const out: Array<{ section: string; product_id: number; quantity: number; mandatory: number }> = [];
    for (const [section, table] of [['session', 'plan_session_snapshots'], ['oneoff', 'plan_oneoff_snapshots'], ['periodical', 'plan_periodical_snapshots']]) {
      const { rows } = await db.query<any>(
        `SELECT l.product_id, l.quantity, l.mandatory FROM ${table} l
           JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = l.plan_snapshot_id
          WHERE j.product_set_id = ? ORDER BY l.product_id`, [setId]);
      for (const r of rows) out.push({ section, product_id: Number(r.product_id), quantity: Number(r.quantity), mandatory: Number(r.mandatory) });
    }
    return out;
  }

  beforeAll(async () => {
    gymId = await createTestGym('Plan promotion required products');
    otherGymId = await createTestGym('Plan promotion required other');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
    planId = await plan();
    secondPlanId = await plan();
    lockerId = await product(`Locker ${uniq()}`, 'month', 15);
    towelId = await product(`Towel ${uniq()}`, 'once', 5);
    bottleId = await product(`Bottle ${uniq()}`, 'once', 3);
    presentId = await product(`Present ${uniq()}`, 'once', 7);
    // The Plan already includes `Present`; the Promotion requires it too, so it is not added again.
    for (const p of [planId, secondPlanId]) {
      await db.query(
        `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, action)
         VALUES (?, ?, ?, 1, 'no_benefit')`, [gymId, p, presentId]);
    }
    promoName = `Locker half price ${uniq()}`;
    promotionId = await promotion(promoName, [planId, secondPlanId]);
    // Locker: mandatory, 50% for 3 months. Towel: mandatory, *No promotion*, 2 units.
    // Bottle: optional (never added). Present: mandatory but already in the Plan.
    await db.query(
      `INSERT INTO promotion_periodical (gym_id, promotion_id, product_id, quantity, action, value, requirement)
       VALUES (?, ?, ?, 3, 'percentage_discount', 50, 'mandatory')`, [gymId, promotionId, lockerId]);
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, action, value, requirement)
       VALUES (?, ?, ?, 2, 'no_benefit', NULL, 'mandatory'), (?, ?, ?, 1, 'waive', NULL, 'optional'),
              (?, ?, ?, 1, 'waive', NULL, 'mandatory')`,
      [gymId, promotionId, towelId, gymId, promotionId, bottleId, gymId, promotionId, presentId]);
  });

  it('unconfirmed, answers 409 naming the Promotion and each missing Product, and creates nothing', async () => {
    const memberId = await member();
    const res = await assign(memberId, { promotion_ids: [promotionId] });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('promotion_requires_products');
    const byId = new Map(res.body.products.map((p: any) => [p.id, p]));
    expect([...byId.keys()].sort()).toEqual([lockerId, towelId].sort());
    expect(byId.get(lockerId)).toMatchObject({ category: 'periodical', quantity: 1 });
    expect(byId.get(towelId)).toMatchObject({ category: 'oneoff', quantity: 2 });
    expect((byId.get(lockerId) as any).required_by).toEqual([expect.objectContaining({ id: promotionId, name: promoName })]);
    expect(await setsOf(memberId)).toEqual([]);
  });

  it('confirmed, adds the missing lines once, applies the Promotion and bills its treatment', async () => {
    const memberId = await member();
    const res = await assign(memberId, { promotion_ids: [promotionId], confirm_required_products: true });
    expect(res.status).toBe(201);
    expect(res.body.applied_promotion_ids).toEqual([promotionId]);
    const [setId] = await setsOf(memberId);
    const lines = await linesOf(setId);
    expect(lines.filter((l) => l.product_id === presentId)).toHaveLength(1);
    expect(lines.find((l) => l.product_id === lockerId)).toEqual({ section: 'periodical', product_id: lockerId, quantity: 1, mandatory: 0 });
    expect(lines.find((l) => l.product_id === towelId)).toEqual({ section: 'oneoff', product_id: towelId, quantity: 2, mandatory: 0 });
    expect(lines.some((l) => l.product_id === bottleId)).toBe(false);

    const review = await staff('get', `/product-sets/${setId}/review`);
    expect(review.status).toBe(200);
    const { rows: [locker] } = await db.query<any>('SELECT name FROM products WHERE id = ?', [lockerId]);
    const lockerLine = review.body.initial_payment.lines.find((l: any) => l.name === locker.name);
    expect(lockerLine).toBeDefined();
    expect(lockerLine.reasons).toEqual([expect.objectContaining({ source: 'promotion', action: 'percentage_discount', value: 50, name: promoName })]);
  });

  it('declining (resubmitting without the Promotion) assigns the Plan with no required lines', async () => {
    const memberId = await member();
    expect((await assign(memberId, { promotion_ids: [promotionId] })).status).toBe(409);
    const res = await assign(memberId, { promotion_ids: [] });
    expect(res.status).toBe(201);
    const [setId] = await setsOf(memberId);
    const ids = (await linesOf(setId)).map((l) => l.product_id);
    expect(ids).toContain(presentId);
    expect(ids).not.toContain(lockerId);
    expect(ids).not.toContain(towelId);
  });

  it('refuses a required Product that is no longer active and creates nothing', async () => {
    const memberId = await member();
    const inactiveId = await product(`Inactive ${uniq()}`, 'once', 4, 'inactive');
    const promo = await promotion(`Needs inactive ${uniq()}`, [planId]);
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, action, requirement)
       VALUES (?, ?, ?, 1, 'waive', 'mandatory')`, [gymId, promo, inactiveId]);
    const res = await assign(memberId, { promotion_ids: [promo], confirm_required_products: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('required_product_unavailable');
    expect(await setsOf(memberId)).toEqual([]);
  });

  it('the cart path asks the same rule when a plan is added to an open Draft', async () => {
    const memberId = await member();
    expect((await assign(memberId)).status).toBe(201);
    const [setId] = await setsOf(memberId);
    const before = await linesOf(setId);
    const add = (extra: Record<string, unknown>) => staff('post', `/product-sets/${setId}/plans`).send({
      membership_plan_id: secondPlanId, beneficiary_member_ids: [memberId], promotion_ids: [promotionId], ...extra,
    });

    const refused = await add({});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('promotion_requires_products');
    expect(await linesOf(setId)).toEqual(before);

    const added = await add({ confirm_required_products: true });
    expect(added.status).toBe(200);
    const after = await linesOf(setId);
    expect(after.filter((l) => l.product_id === lockerId)).toHaveLength(1);
    expect(after.filter((l) => l.product_id === towelId)).toHaveLength(1);
    // The other gym's admin cannot reach the set.
    expect((await staff('post', `/product-sets/${setId}/plans`, otherGymId).send({
      membership_plan_id: secondPlanId, promotion_ids: [promotionId], confirm_required_products: true,
    })).status).toBe(404);
  });
});
