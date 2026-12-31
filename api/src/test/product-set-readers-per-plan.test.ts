// #4881 stage 3 — every reader of a Product Set holding several Membership Plans reads each plan on its
// own. The Member card, `GET /me/membership`, the set's own read, the forecast, the first charge and the
// consistency report used to answer for the plan linked first, so what a member or staff saw (and in two
// cases what was billed) depended on the order the plans were assigned in.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { findPlanAssignmentDrift } from '../api/plan-assignment-drift';
import { planScheduledEvents } from '../api/product-set-configuration';
import { advanceBillingDate } from '../domain/billingDate';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'get' | 'post', path: string, gym = gymId) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(name: string, price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, name]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}

async function member(clerk: string | null = null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'RPP Owner', `rpp-${uniq()}@t.com`, clerk]);
  return Number(insertId);
}

/**
 * A Product Set holding plans no assignment represents (chosen in the Members App, or added to the cart
 * as plan snapshots), linked in the order given.
 */
async function versionOf(owner: number, status: string, plans: Array<{ planId: number; startsAt?: string }>) {
  const { insertId: setId } = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, membership_plan_id, status, starts_at, cancelled_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, owner, plans[0].planId, status, TODAY, status === 'cancelled' ? new Date() : null]);
  const snapshots: number[] = [];
  for (const p of plans) {
    const { insertId } = await db.query(
      `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at, membership_fee_price,
          recurring_billing_interval, recurring_billing_unit)
       VALUES (?, ?, ?, ?, ?, 30, 1, 'month')`, [gymId, owner, p.planId, status, p.startsAt ?? TODAY]);
    await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [setId, insertId]);
    snapshots.push(Number(insertId));
  }
  return { setId: Number(setId), snapshots };
}

/** A member whose Active Product Set holds two running plans, `a` linked first. */
async function twoPlanActiveSet() {
  const owner = await member();
  const names = [`RPP First ${uniq()}`, `RPP Further ${uniq()}`];
  const ids: number[] = [];
  for (const [i, name] of names.entries()) {
    const res = await staff('post', `/membership-plans/${await plan(name, 30 + i * 20)}/assign`).send({
      owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    ids.push(Number(res.body.id));
  }
  const act = await staff('post', `/user-memberships/${ids[0]}/activate`).send({ on_conflict: 'add' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, a: ids[0], b: ids[1], names, setId: Number(rows[0].id) };
}

async function product(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, sharing_type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'individual', 'month', 'active', 'public', 'EUR', '10.00', 'inclusive')`, [gymId, name]);
  return Number(insertId);
}

/** A recurring Product of the version itself, belonging to none of its plans. */
async function recurringLine(owner: number, setId: number, productId: number) {
  const { insertId } = await db.query(
    `INSERT INTO product_periodical_snapshots (gym_id, member_id, product_id, product_name, status, starts_at, billing_frequency, unit_price, quantity)
     VALUES (?, ?, ?, 'RPP line', 'active', ?, 'month', 10, 1)`, [gymId, owner, productId, TODAY]);
  await db.query('UPDATE product_periodical_snapshots SET source_id = id WHERE id = ?', [insertId]);
  await db.query('INSERT INTO product_set_periodical_snapshots (product_set_id, product_periodical_snapshot_id) VALUES (?, ?)', [setId, insertId]);
}

const configuration = async (owner: number) => {
  const res = await staff('get', `/user-memberships/member/${owner}/configuration`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const names = (plans: Array<{ plan_name: string | null }>) => plans.map((p) => p.plan_name);

beforeAll(async () => {
  gymId = await createTestGym('Product Set readers per plan gym');
  otherGymId = await createTestGym('Product Set readers per plan other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the Member card describes a version by every plan it holds (#4881 stage 3)', () => {
  it('names both plans of the Active version, and answers nothing to another gym', async () => {
    const { owner, names: expected, setId } = await twoPlanActiveSet();
    expect(names((await configuration(owner)).current_product_set.plans)).toEqual(expected);

    const detail = await staff('get', `/product-sets/${setId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.plans.map((p: any) => [p.planName, p.membershipFeePrice])).toEqual([[expected[0], 30], [expected[1], 50]]);
    // The version's own configuration states no plan: none of the two stands for it.
    expect(detail.body.configuration).toMatchObject({ planName: null, membershipFeePrice: null, planBenefits: [] });

    const foreign = await staff('get', `/user-memberships/member/${owner}/configuration`, otherGymId);
    expect(foreign.body?.current_product_set ?? null).toBeNull();
    expect((await staff('get', `/product-sets/${setId}`, otherGymId)).status).toBe(404);
  });

  for (const status of ['in_cart', 'pending_payment']) {
    it(`lists every plan of an ${status} version that no assignment represents, the one linked first included`, async () => {
      const owner = await member();
      const [one, two] = [`RPP One ${uniq()}`, `RPP Two ${uniq()}`];
      const { setId } = await versionOf(owner, status, [{ planId: await plan(one, 30) }, { planId: await plan(two, 50) }]);
      const set = (await configuration(owner)).product_sets.find((ps: any) => ps.id === setId);
      expect(names(set.plans)).toEqual([one, two]);
      expect(names(set.added_plans)).toEqual([one, two]);
    });
  }
});

describe('a plan cancelled before it was paid is a past plan of its own (#4881 stage 3)', () => {
  it('lists each plan of the cancelled version with its own name and start date, in both apps', async () => {
    const clerk = `rpp-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const owner = await member(clerk);
    const [one, two] = [`RPP One ${uniq()}`, `RPP Two ${uniq()}`];
    const later = advanceBillingDate(TODAY, 1, 'month');
    const { setId, snapshots } = await versionOf(owner, 'cancelled',
      [{ planId: await plan(one, 30) }, { planId: await plan(two, 50), startsAt: later }]);

    const staffView = (await configuration(owner)).cancelled_product_sets;
    expect(staffView.map((r: any) => [r.id, r.plan_snapshot_id, r.plan_name, r.starts_at])).toEqual([
      [setId, snapshots[0], one, TODAY], [setId, snapshots[1], two, later],
    ]);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const me = await request.get('/me/membership').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(names(me.body.past_memberships).sort()).toEqual([one, two].sort());
    expect(new Set(me.body.past_memberships.map((p: any) => p.plan_snapshot_id))).toEqual(new Set(snapshots));
  });

  it('names the plan that ended when the plan linked first is an assignment', async () => {
    const owner = await member();
    const [assigned, ended] = [`RPP Assigned ${uniq()}`, `RPP Ended ${uniq()}`];
    const { snapshots } = await versionOf(owner, 'cancelled', [{ planId: await plan(assigned, 30) }, { planId: await plan(ended, 50) }]);
    await db.query(
      `UPDATE plan_snapshots SET anchor_plan_snapshot_id = id, assignment_status = 'cancelled' WHERE id = ?`, [snapshots[0]]);
    expect(names((await configuration(owner)).cancelled_product_sets)).toEqual([ended]);
  });
});

describe('the payment a member is asked for is for every plan of the version (#4881 stage 3)', () => {
  it('GET /me/membership names them all, and states a cadence only when they share it', async () => {
    const clerk = `rpp-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const owner = await member(clerk);
    const [one, two] = [`RPP One ${uniq()}`, `RPP Two ${uniq()}`];
    const { snapshots } = await versionOf(owner, 'pending_payment', [{ planId: await plan(one, 30) }, { planId: await plan(two, 50) }]);
    const pending = async () => {
      vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
      const me = await request.get('/me/membership').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
      expect(me.status, JSON.stringify(me.body)).toBe(200);
      return me.body.pending_membership;
    };
    expect(await pending()).toMatchObject({ plan_name: `${one}, ${two}`, billing_interval: 1, billing_unit: 'month' });
    await db.query('UPDATE plan_snapshots SET recurring_billing_interval = 3 WHERE id = ?', [snapshots[1]]);
    expect(await pending()).toMatchObject({ billing_interval: null, billing_unit: null });
  });
});

describe('a version\'s own recurring Products end with its last plan (#4881 stage 3)', () => {
  const lineDates = (events: Array<{ date: string; lines: Array<{ product_id: number | null }> }>, productId: number) =>
    events.filter((e) => e.lines.some((l) => l.product_id === productId)).map((e) => e.date);

  for (const which of ['first', 'further'] as const) {
    it(`keep billing after the ${which} plan ends while the other runs on, and stop when both have ended`, async () => {
      const { owner, a, b, setId } = await twoPlanActiveSet();
      const locker = await product(`RPP Locker ${uniq()}`);
      await recurringLine(owner, setId, locker);
      const end = advanceBillingDate(TODAY, 40, 'day');
      const endPlan = (id: number) => db.query('UPDATE plan_snapshots SET ends_at = ? WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [end, gymId, id]);
      const billed = async () => lineDates(await planScheduledEvents(
        gymId, setId, TODAY, 6, db, { horizonUntil: advanceBillingDate(TODAY, 5, 'month') }), locker);
      await endPlan(which === 'first' ? a : b);
      expect((await billed()).some((d) => d > end)).toBe(true);
      await endPlan(which === 'first' ? b : a);
      const both = await billed();
      expect(both.length).toBeGreaterThan(0);
      expect(both.every((d) => d <= end)).toBe(true);
    });
  }

  for (const which of ['first', 'further'] as const) {
    it(`stay on the cart's forecast when the ${which} plan is marked to cancel`, async () => {
      const { owner, a, b, setId } = await twoPlanActiveSet();
      const name = `RPP Locker ${uniq()}`;
      await recurringLine(owner, setId, await product(name));
      const marked = await staff('post', `/user-memberships/${which === 'first' ? a : b}/mark-cancel`);
      expect(marked.status, JSON.stringify(marked.body)).toBe(200);
      const res = await staff('get', `/product-sets/${marked.body.product_set_id}/billing-event-simulation`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const dates = res.body.dates.filter((d: any) => d.lines.some((l: any) => l.label === 'RPP line')).map((d: any) => d.date);
      expect(dates.length).toBeGreaterThan(1);
    });
  }
});

describe('the first charge of a version that keeps a running plan (#4881 stage 3)', () => {
  for (const which of ['first', 'further'] as const) {
    it(`owes what the cart adds when the edited plan is the ${which} one`, async () => {
      const { owner, a, b } = await twoPlanActiveSet();
      const edited = which === 'first' ? a : b;
      expect((await staff('post', `/user-memberships/${edited}/pause`)).status).toBe(200);
      const draft = await staff('post', `/user-memberships/${edited}/edit-draft`);
      expect(draft.status, JSON.stringify(draft.body)).toBe(201);
      const { rows } = await db.query<any>(
        `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, owner]);
      const cartId = Number(rows[0].id);
      const added = await staff('post', `/product-sets/${cartId}/services`).send({ product_id: await product(`RPP Locker ${uniq()}`), quantity: 1 });
      expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
      const review = await staff('get', `/product-sets/${cartId}/review`);
      expect(review.body.amount_due, JSON.stringify(review.body)).toBeGreaterThan(0);

      const paid = await staff('post', `/user-memberships/${draft.body.id}/save-and-pay`).send({ on_conflict: 'add' });
      expect(paid.status, JSON.stringify(paid.body)).toBe(200);
      const { rows: events } = await db.query<any>(
        `SELECT amount FROM billing_events WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded'`, [gymId, cartId]);
      expect(events.map((e: any) => Number(e.amount))).toEqual([review.body.amount_due]);
    });
  }
});

describe('the consistency report looks at every plan of an Active version (#4881 stage 3)', () => {
  for (const which of ['first', 'further'] as const) {
    it(`reports the ${which} plan when no assignment answers for it`, async () => {
      const { a, b, setId } = await twoPlanActiveSet();
      const check = async () => (await findPlanAssignmentDrift(db as any, gymId)).checks
        .find((c) => c.name === 'active_plan_without_anchor')!.sample.filter((r) => Number(r.product_set_id) === setId);
      expect(await check()).toEqual([]);
      const { rows } = await db.query<any>(
        `SELECT s.id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
          WHERE j.product_set_id = ? AND s.anchor_plan_snapshot_id = ?`, [setId, which === 'first' ? a : b]);
      await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = NULL WHERE id = ?', [rows[0].id]);
      expect((await check()).map((r) => Number(r.plan_snapshot_id))).toEqual([Number(rows[0].id)]);
      await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = ? WHERE id = ?', [which === 'first' ? a : b, rows[0].id]);
    });
  }
});
