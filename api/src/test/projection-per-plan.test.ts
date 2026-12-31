// #4881 stage 1 — activating a version resolves every plan of the Product Set on its own: which plan is
// linked first never decides what happens to the others. Reported as an HTTP 500 at the
// `project_plan_assignments` stage when the cart that cancels one plan of several was confirmed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';
import { cloneConfiguration } from '../api/product-set-bridge';
import { createDraft } from '../api/product-sets';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number, memberLimit = 1): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', ?, NULL, 6, 0, 0)`, [gymId, `PPP-Plan-${uniq()}`, String(memberLimit)]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `ppp-${uniq()}@t.com`]);
  return Number(insertId);
}
async function assign(owner: number, planId: number, beneficiaries: number[]): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: beneficiaries, starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await db.query<any>(
  'SELECT assignment_status FROM plan_snapshots WHERE id = ? AND anchor_plan_snapshot_id = id', [id])).rows[0]?.assignment_status));

/**
 * A member whose Active Product Set holds two plans, each its own assignment: `a` first (covering the
 * owner), `b` further (covering only `covered`, another Member the owner pays for).
 */
async function twoPlanActiveSet(extra: Array<(owner: number, covered: number) => Promise<number>> = []) {
  const owner = await member('Cancel Set Owner');
  const covered = await member('Cancel Set Covered');
  const f = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, f.insertId, owner]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, f.insertId, covered]);
  const a = await assign(owner, await plan(30), [owner]);
  const b = await assign(owner, await plan(50), [covered]);
  const others: number[] = [];
  for (const add of extra) others.push(await add(owner, covered));
  const act = await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(await statuses(a, b)).toEqual(['active', 'active']);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, covered, a, b, others, setId: Number(rows[0].id) };
}


/** The assignment's status, as the assignments API reports it. */
async function statusOf(id: number): Promise<string> {
  const res = await staff('get', `/user-memberships/${id}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.status;
}

/** The owner's Active Product Set: its id, its Membership Plan and the assignments it bills. */
async function activeSet(owner: number) {
  const { rows } = await db.query<any>(
    `SELECT id, membership_plan_id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  const { rows: links } = await db.query<any>(
    `SELECT s.anchor_plan_snapshot_id AS anchor FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND j.entitlement_only = 0 ORDER BY j.id`, [rows[0].id]);
  return {
    id: Number(rows[0].id), membershipPlanId: rows[0].membership_plan_id == null ? null : Number(rows[0].membership_plan_id),
    billed: links.map((l: any) => Number(l.anchor)),
  };
}
const planOf = async (assignment: number) => Number((await db.query<any>(
  'SELECT membership_plan_id FROM plan_snapshots WHERE id = ?', [assignment])).rows[0].membership_plan_id);

beforeAll(async () => {
  gymId = await createTestGym('Projection per plan gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Projection per plan other gym');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

/** Marks plans in the owner's cart and confirms the cart; answers the activated set's id. */
async function confirmMarks(marks: Array<['mark-cancel' | 'mark-reactivate', number]>): Promise<number> {
  let setId = 0;
  for (const [mark, id] of marks) {
    const res = await staff('post', `/user-memberships/${id}/${mark}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    setId = Number(res.body.product_set_id ?? setId);
  }
  const res = await staff('post', `/product-sets/${setId}/activate`);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return setId;
}
/** What must not move for a plan another plan's change leaves alone. */
const identity = async (assignment: number, setId: number) => (await db.query<any>(
  `SELECT s.id AS snapshot, s.anchor_plan_snapshot_id AS anchor, s.status, s.ends_at, s.purchased_at,
          a.assignment_status, a.assignment_ends_at, a.assignment_closed_at
     FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
     JOIN plan_snapshots a ON a.id = s.anchor_plan_snapshot_id
    WHERE j.product_set_id = ? AND j.entitlement_only = 0 AND s.anchor_plan_snapshot_id = ?`, [setId, assignment])).rows;
const assignmentsOf = async (owner: number) => (await db.query<any>(
  'SELECT id FROM plan_snapshots WHERE gym_id = ? AND member_id = ? AND anchor_plan_snapshot_id = id ORDER BY id', [gymId, owner]))
  .rows.map((r: any) => Number(r.id));
const CANCELLED = ['cancelled', 'active_cancel_at_period_end'];

describe('confirming a cart that cancels one plan of several (#4881)', () => {
  for (const which of ['first', 'further'] as const) {
    it(`cancelling the ${which} plan leaves the other one exactly as it was`, async () => {
      const { owner, a, b, setId } = await twoPlanActiveSet();
      const [gone, stays] = which === 'first' ? [a, b] : [b, a];
      const before = await identity(stays, setId);
      expect(before).toHaveLength(1);

      const next = await confirmMarks([['mark-cancel', gone]]);

      expect(CANCELLED).toContain(await statusOf(gone));
      expect(await statusOf(stays)).toBe('active');
      expect(await activeSet(owner)).toMatchObject({ id: next, billed: [stays] });
      expect(await identity(stays, next)).toEqual(before);
      expect(await assignmentsOf(owner)).toEqual([a, b]);
    });
  }

  it('a paused plan stays paused when another plan is cancelled', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const paused = await staff('post', `/user-memberships/${a}/pause`);
    expect(paused.status, JSON.stringify(paused.body)).toBeLessThan(300);
    await confirmMarks([['mark-cancel', b]]);
    expect(await statusOf(a)).toBe('paused');
    expect((await activeSet(owner)).billed).toEqual([a]);
  });

  it("the cancelled plan's end date is never handed to the plan that stays", async () => {
    const { owner, a, b } = await twoPlanActiveSet([async (_owner, _covered) => {
      const carts = await db.query<any>(
        "SELECT id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = id AND assignment_status = 'in_cart' ORDER BY id LIMIT 1", [gymId]);
      const first = Number(carts.rows[0].id);
      const res = await (request as any).put(`/user-memberships/${first}`).set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId).send({ ends_at: '2099-12-31' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return first;
    }]);
    const endOf = async (id: number) => (await db.query<any>(
      "SELECT DATE_FORMAT(assignment_ends_at, '%Y-%m-%d') AS d FROM plan_snapshots WHERE id = ?", [id])).rows[0].d;
    expect([await endOf(a), await endOf(b)]).toEqual(['2099-12-31', null]);
    await confirmMarks([['mark-cancel', a]]);
    expect(await endOf(b)).toBeNull();
    expect((await activeSet(owner)).billed).toEqual([b]);
  });

  it('with three plans, cancelling two keeps the third', async () => {
    const { owner, a, b, others: [c] } = await twoPlanActiveSet([async (payer, covered) => {
      const third = await member('Third Covered');
      await db.query(`INSERT INTO family_members (gym_id, family_id, member_id, is_owner)
        SELECT gym_id, family_id, ?, 0 FROM family_members WHERE member_id = ?`, [third, covered]);
      return assign(payer, await plan(20), [third]);
    }]);
    expect((await activeSet(owner)).billed).toEqual([a, b, c]);

    await confirmMarks([['mark-cancel', a], ['mark-cancel', b]]);
    expect(await statusOf(c)).toBe('active');
    expect(CANCELLED).toContain(await statusOf(a));
    expect(CANCELLED).toContain(await statusOf(b));
    expect((await activeSet(owner)).billed).toEqual([c]);
  });

  it('cancelling every plan leaves a plan-less set', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    await confirmMarks([['mark-cancel', a], ['mark-cancel', b]]);
    expect(CANCELLED).toContain(await statusOf(a));
    expect(CANCELLED).toContain(await statusOf(b));
    expect((await activeSet(owner)).billed).toEqual([]);
  });

  it('is tenant-scoped: another gym cannot confirm the cart', async () => {
    const { a, b } = await twoPlanActiveSet();
    const mark = await staff('post', `/user-memberships/${a}/mark-cancel`);
    expect((await staff('post', `/product-sets/${mark.body.product_set_id}/activate`, otherGymId)).status).toBe(404);
    expect(await statusOf(b)).toBe('active');
  });
});

describe('a version that freezes new plans (#4881)', () => {
  const actor = { name: 'Staff', type: 'staff' };
  /** Activates a version of the owner's chain holding these Membership Plans, none opened beforehand. */
  async function freeze(owner: number, planIds: number[]): Promise<number> {
    return db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planIds[0], startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      for (const id of planIds) {
        await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: id, membershipFeePrice: 20, startsAt: TODAY });
      }
      const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
      return d.productSet.id;
    });
  }

  it('opens an assignment for every plan, and a later version replaces every one it leaves out', async () => {
    const owner = await member('Freeze Owner');
    await freeze(owner, [await plan(10), await plan(20)]);
    const [a, b, ...none] = await assignmentsOf(owner);
    expect(none).toEqual([]);
    expect(await statuses(a, b)).toEqual(['active', 'active']);
    expect((await activeSet(owner)).billed).toEqual([a, b]);

    await freeze(owner, [await plan(30)]);
    expect(await statuses(a, b)).toEqual(['superseded', 'superseded']);
    const c = (await assignmentsOf(owner)).at(-1)!;
    expect(await statuses(c)).toEqual(['active']);
    expect((await activeSet(owner)).billed).toEqual([c]);
  });

  it('a running plan stored without an assignment gets one at the next version, and the other plan is untouched', async () => {
    // The shape a further plan bought in the Members App was left in before #4881.
    const owner = await member('Unnamed Plan Owner');
    const planA = await plan(10); const planB = await plan(20);
    const setId = await freeze(owner, [planA, planB]);
    const [a, b] = await assignmentsOf(owner);
    await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = NULL, assignment_status = NULL WHERE id = ?', [b]);
    const before = await identity(a, setId);

    const next = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planA, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await cloneConfiguration(tx, gymId, setId, d.productSet.id);
      const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
      return d.productSet.id;
    });
    const billed = (await activeSet(owner)).billed;
    expect(billed).toHaveLength(2);
    expect(await identity(a, next)).toEqual(before);
    const opened = billed.find((id: number) => id !== a)!;
    expect(await planOf(opened)).toBe(planB);
    expect(await statuses(a, opened)).toEqual(['active', 'active']);
  });
});
