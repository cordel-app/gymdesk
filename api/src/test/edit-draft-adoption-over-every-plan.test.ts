// #4471 stage 8 — what `⋮ → Edit` on a running plan may adopt is read over every plan the owner's open
// Draft carries, never over its first plan alone. A product cart that a new plan was assigned into
// (#4434) links the running plan unchanged first and carries the new plan after it. Before this stage
// the cart passed as "plain" (#2858) only because its first plan is a shared link, so `⋮ → Edit` on the
// running plan copied that plan into the new-plan cart; a cart whose first plan was the new one was not
// adopted and handed back its Draft assignment instead. Now both are the same: a Draft carrying a new
// plan is never adopted, and `⋮ → Edit` returns that Draft assignment (reused), whatever the order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym,
  createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `EDA-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await db.query<any>(
  'SELECT assignment_status FROM plan_snapshots WHERE id = ? AND anchor_plan_snapshot_id = id', [id])).rows[0]?.assignment_status ?? null));
const carts = async (owner: number) => (await db.query<any>(
  `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status IN ('in_cart', 'pending_payment')`,
  [gymId, owner])).rows.map((r: any) => Number(r.id));
const setPlanSnapshots = async (setId: number) => (await db.query<any>(
  'SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0 ORDER BY id', [setId]))
  .rows.map((r: any) => Number(r.plan_snapshot_id));

/** A member with a running plan and an open product cart (Members → Products), which links it unchanged. */
async function runningPlanWithProductCart() {
  const { insertId: owner } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Edit Adoption Member', `eda-${uniq()}@t.com`]);
  const running = await createTestDraftAssignment(gymId, Number(owner), await plan(30));
  await activateTestAssignment(gymId, running);
  const draft = await staff('post', '/product-sets/draft').send({ member_id: owner });
  expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
  const [cart] = await carts(Number(owner));
  return { owner: Number(owner), running, cart };
}

beforeAll(async () => {
  gymId = await createTestGym('Edit draft adoption gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Edit draft adoption other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('`⋮ → Edit` adopts only a Draft that carries no new plan, read over every plan (#4471 stage 8)', () => {
  it('a product cart a new plan was assigned into is not adopted: Edit returns that Draft assignment', async () => {
    const { owner, running, cart } = await runningPlanWithProductCart();
    const added = await staff('post', `/membership-plans/${await plan(50)}/assign`).send({
      owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const newPlan = Number(added.body.id);
    expect(await carts(owner)).toEqual([cart]);
    const before = await setPlanSnapshots(cart);
    expect(before[0]).toBe(running); // the running plan is the cart's first plan, a shared link

    const edit = await staff('post', `/user-memberships/${running}/edit-draft`);
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body).toEqual({ id: newPlan, reused: true });

    // Nothing was copied into the cart, the running plan is untouched, and it is still the only cart.
    expect(await setPlanSnapshots(cart)).toEqual(before);
    expect(await statuses(running, newPlan)).toEqual(['active', 'in_cart']);
    expect(await carts(owner)).toEqual([cart]);
  });

  it('a plain product cart is still adopted: the edited plan is copied into it', async () => {
    const { owner, running, cart } = await runningPlanWithProductCart();
    const edit = await staff('post', `/user-memberships/${running}/edit-draft`);
    expect(edit.status, JSON.stringify(edit.body)).toBe(201);
    expect(edit.body.reused).toBe(false);
    expect(await carts(owner)).toEqual([cart]);
    expect(await setPlanSnapshots(cart)).toContain(Number(edit.body.id));
    expect(await statuses(running, Number(edit.body.id))).toEqual(['active', 'in_cart']);
  });

  it('keeps tenants apart: another gym cannot edit the running plan', async () => {
    const { owner, running, cart } = await runningPlanWithProductCart();
    const before = await setPlanSnapshots(cart);
    const edit = await staff('post', `/user-memberships/${running}/edit-draft`, otherGymId);
    expect(edit.status).toBe(404);
    expect(await setPlanSnapshots(cart)).toEqual(before);
    expect(await carts(owner)).toEqual([cart]);
  });
});
