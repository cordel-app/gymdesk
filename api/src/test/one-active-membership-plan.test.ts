// #956 — "one member, one active Membership Plan", across all three paths that
// can create a `user_memberships` row:
//
//   POST /user-memberships                     (the Member card's assign)
//   POST /user-memberships/:id/assign-new-plan (Assign New Plan, #412)
//   POST /membership-plans/:id/assign          (the Plans page's Assign modal, #376)
//
// The rule it replaces is #634 §6/§14 ("several plans in parallel, but only one
// of each type", migration 172); migration 213 restores migration 007's
// single-column UNIQUE index on `active_member_key`, which is the half of the
// invariant the database holds.
//
// **#1108 stage 1 moved where it is enforced, not what it says.** Every
// assignment path now creates a **Draft**, which is deliberately outside
// `LIVE_ASSIGNMENT_STATUSES` (Q2) — a replacement has to be configurable beside
// the plan it replaces — so the 409, the `confirm` and the supersede all happen
// on the one `draft -> active` commit (`POST /:id/activate`). Everything below
// therefore assigns, then commits, and asserts the same four things it always
// did: what blocks a new plan, what the refusal leaves untouched, what
// confirming cancels and how the two plans are dated. The index still backstops
// the commit, because `active_member_key` is populated the moment the row goes
// active.
//
// The Draft state in its own right — that a Draft bills nothing, is not
// bookable and is not the member's plan — is `draft-membership-assignment.test.ts`.

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { loadMemberProfessionalServiceGrants } from '../domain/memberProfessionalServices';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, legacyChildQuery, createTestFamily } from './helpers';
import { ACTIVE_PLAN_EXISTS } from '../domain/oneActivePlan';
import { planSnapshotInheritedSql } from '../api/plan-snapshot-lines';
import { legacyProductInsert } from './legacyProductFixture';
import { testAssignmentWrite } from './assignmentFixture';

let gymId: string;
let otherGymId: string;

beforeAll(async () => {
  gymId = await createTestGym('One Active Plan Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('One Active Plan Other Gym');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createPlan(
  gym: string,
  name: string,
  memberLimit: '1' | '2' | 'family' = '1',
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', ?)`,
    [gym, `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, memberLimit],
  );
  return insertId;
}

async function createMember(gym: string, name = 'OAP Member'): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `oap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId;
}

function post(path: string, body: unknown, gym = gymId) {
  return request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);
}

/** The `draft -> active` commit, which is where the rule is enforced. */
function commit(umId: number, body: unknown = {}, gym = gymId) {
  return post(`/user-memberships/${umId}/activate`, body, gym);
}

/** Assign a plan (always a Draft) and commit it, as a member's first plan would be. */
async function assignLive(
  memberId: number, planId: number, startsAt: string, gym = gymId,
): Promise<number> {
  const created = await post('/user-memberships', {
    member_id: memberId, membership_plan_id: planId, starts_at: startsAt,
  }, gym);
  expect(created.status).toBe(201);
  expect((await commit(created.body.id, {}, gym)).status).toBe(200);
  return created.body.id as number;
}

/** Assign a plan and leave it a Draft, ready for the commit under test. */
async function assignDraft(
  memberId: number, planId: number, startsAt: string, gym = gymId,
): Promise<number> {
  const created = await post('/user-memberships', {
    member_id: memberId, membership_plan_id: planId, starts_at: startsAt,
  }, gym);
  expect(created.status).toBe(201);
  expect(created.body.status).toBe('in_cart');
  return created.body.id as number;
}

/**
 * A Draft row written the way assignments were before #1325 PR 3e — no version
 * behind it. The API refuses a second in-flight Draft for a member (one version
 * in flight per owner), so a race between two Drafts of one member can only be
 * staged with a legacy row, which is exactly what the commit lock still guards.
 */
async function legacyDraft(memberId: number, planId: number, startsAt: string, gym = gymId): Promise<number> {
  const { insertId } = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, starts_at, status)
     VALUES (?, ?, ?, ?, 'in_cart')`,
    [gym, memberId, planId, startsAt],
  );
  await legacyChildQuery(
    'INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)',
    [gym, insertId, memberId],
  );
  return insertId;
}

async function assignmentsOf(memberId: number) {
  const { rows } = await db.query(
    `SELECT id, membership_plan_id, status, closed_at,
            DATE_FORMAT(starts_at, '%Y-%m-%d') AS starts_at,
            DATE_FORMAT(ends_at, '%Y-%m-%d') AS ends_at
     FROM ${TEST_ASSIGNMENTS} um WHERE member_id = ? ORDER BY id ASC`,
    [memberId],
  );
  return rows;
}

const liveRows = (rows: any[]) => rows.filter((r) => r.status === 'active' || r.status === 'paused');

// ─── POST /user-memberships ───────────────────────────────────────────────────

describe('POST /user-memberships — the one-active-plan rule', () => {
  it('commits normally when the member has no plan at all (no warning)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, 'First');
    const umId = await assignDraft(memberId, planId, '2026-01-01');
    const res = await commit(umId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
  });

  it('refuses the commit with 409 active_plan_exists, naming both plans', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    const draftId = await assignDraft(memberId, second, '2026-10-01');

    const res = await commit(draftId);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(ACTIVE_PLAN_EXISTS);
    expect(res.body.current_plan.id).toBe(liveId);
    expect(res.body.current_plan.membership_plan_id).toBe(first);
    expect(res.body.current_plan.starts_at).toBe('2026-01-01');
    expect(res.body.conflicts).toHaveLength(1);
  });

  it('cancelling the dialog — i.e. not resending — leaves the plan and its dates untouched', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const created = await post('/user-memberships', {
      member_id: memberId, membership_plan_id: first, starts_at: '2026-01-01', ends_at: '2026-12-31',
    });
    expect(created.status).toBe(201);
    expect((await commit(created.body.id)).status).toBe(200);
    const draftId = await assignDraft(memberId, second, '2026-10-01');
    expect((await commit(draftId)).status).toBe(409);

    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(1);
    const live = rows.find((r: any) => r.id === created.body.id);
    expect(live.status).toBe('active');
    expect(live.ends_at).toBe('2026-12-31');
    expect(live.closed_at).toBeNull();
    // And the refused Draft is still a Draft, ready to be committed or discarded.
    expect(rows.find((r: any) => r.id === draftId).status).toBe('in_cart');
  });

  it('confirm: true cancels the current plan, dates it, and leaves the new one the only live row', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    const draftId = await assignDraft(memberId, second, '2026-10-01');

    const res = await commit(draftId, { confirm: true });
    expect(res.status).toBe(200);

    const rows = await assignmentsOf(memberId);
    expect(rows).toHaveLength(2);
    const old = rows.find((r: any) => r.id === liveId);
    const fresh = rows.find((r: any) => r.id === draftId);
    // Q3: cancelled, closed now, ending where the new plan starts — the two
    // plans meet at one date and never overlap as live rows.
    expect(old.status).toBe('superseded');
    expect(old.ends_at).toBe('2026-10-01');
    expect(old.closed_at).not.toBeNull();
    expect(fresh.status).toBe('active');
    expect(fresh.starts_at).toBe('2026-10-01');
    expect(liveRows(rows)).toHaveLength(1);
  });

  it('records a status_change audit row for the plan it cancelled', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    const draftId = await assignDraft(memberId, second, '2026-10-01');
    expect((await commit(draftId, { confirm: true })).status).toBe(200);

    const rows = await statusChangeRows(gymId, liveId);
    expect(rows[rows.length - 1]).toMatchObject({ previous_status: 'active', new_status: 'superseded' });
  });

  it('counts a paused plan as the one plan (#956 Q2)', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    expect((await post(`/user-memberships/${liveId}/pause`, {})).status).toBe(200);

    const draftId = await assignDraft(memberId, second, '2026-10-01');
    const refused = await commit(draftId);
    expect(refused.status).toBe(409);
    expect(refused.body.current_plan.status).toBe('paused');

    expect((await commit(draftId, { confirm: true })).status).toBe(200);
    const rows = await assignmentsOf(memberId);
    expect(rows.find((r: any) => r.id === liveId).status).toBe('superseded');
  });

  it('a future-dated assignment counts too — it is stored active', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    await assignLive(memberId, first, '2099-01-01');
    const draftId = await assignDraft(memberId, second, '2099-06-01');
    expect((await commit(draftId)).status).toBe(409);
  });

  it('a cancelled or expired plan never blocks a new one, and history is kept', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    await post(`/user-memberships/${liveId}/close`, { confirm: true });

    const draftId = await assignDraft(memberId, second, '2026-10-01');
    expect((await commit(draftId)).status).toBe(200);
    const rows = await assignmentsOf(memberId);
    // The old plan is not deleted: both rows are still there.
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.id === liveId).status).toBe('cancelled');
  });

  it('refuses a replacement that starts before the plan it replaces', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-06-01');
    const draftId = await assignDraft(memberId, second, '2026-01-01');

    const res = await commit(draftId, { confirm: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/earlier than/);
    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(1);
    expect(rows.find((r: any) => r.id === liveId).status).toBe('active');
    expect(rows.find((r: any) => r.id === draftId).status).toBe('in_cart');
  });

  it('another gym\'s live plan for a same-named member is not a conflict (tenant isolation)', async () => {
    const theirs = await createMember(otherGymId);
    const theirPlan = await createPlan(otherGymId, 'Theirs');
    await assignLive(theirs, theirPlan, '2026-01-01', otherGymId);

    const ours = await createMember(gymId);
    const ourPlan = await createPlan(gymId, 'Ours');
    const draftId = await assignDraft(ours, ourPlan, '2026-01-01');
    expect((await commit(draftId)).status).toBe(200);
  });

  it('two concurrent confirmed replacements cannot leave two live plans', async () => {
    // Here the member *does* have a live plan, so both commits serialise on its
    // FOR UPDATE lock and the loser finds nothing live to supersede.
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const third = await createPlan(gymId, 'Gold');
    await assignLive(memberId, first, '2026-01-01');
    const b = await assignDraft(memberId, second, '2026-10-01');
    const c = await legacyDraft(memberId, third, '2026-10-01');

    const results = await Promise.all([
      commit(b, { confirm: true }),
      commit(c, { confirm: true }),
    ]);
    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(1);
    // A loser may take the winner down with it when one Draft has no version
    // (see above); what must hold is that two plans are never live.
    expect(results.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
  });
});

// ─── POST /user-memberships/:id/assign-new-plan ───────────────────────────────

describe('POST /user-memberships/:id/assign-new-plan — supersede shape', () => {
  it('cancels the superseded row and dates it, rather than expiring it', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');

    const res = await post(`/user-memberships/${liveId}/assign-new-plan`, {
      membership_plan_id: second, starts_at: '2026-10-01',
    });
    expect(res.status).toBe(201);
    // #1108 stage 1: the successor is a Draft and the plan it replaces is still
    // running — the supersede is the commit's.
    expect(res.body.status).toBe('in_cart');
    expect((await assignmentsOf(memberId)).find((r: any) => r.id === liveId).status).toBe('active');

    expect((await commit(res.body.id, { confirm: true })).status).toBe(200);
    const rows = await assignmentsOf(memberId);
    const old = rows.find((r: any) => r.id === liveId);
    expect(old.status).toBe('superseded');
    expect(old.ends_at).toBe('2026-10-01');
    expect(old.closed_at).not.toBeNull();
    expect(rows.filter((r: any) => r.status === 'active')).toHaveLength(1);
  });

  it('drafts the successor with no confirm — replacement is the route\'s whole contract', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');
    const res = await post(`/user-memberships/${liveId}/assign-new-plan`, {
      membership_plan_id: second, starts_at: '2026-02-01',
    });
    expect(res.status).toBe(201);
  });

  it('refuses a start date earlier than the plan being replaced, on the commit', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-06-01');
    const res = await post(`/user-memberships/${liveId}/assign-new-plan`, {
      membership_plan_id: second, starts_at: '2026-01-01',
    });
    expect(res.status).toBe(201);

    expect((await commit(res.body.id, { confirm: true })).status).toBe(400);
    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(1);
    expect(rows.find((r: any) => r.id === liveId).status).toBe('active');
  });
});

// ─── POST /membership-plans/:id/assign ────────────────────────────────────────

describe('POST /membership-plans/:id/assign — the one-active-plan rule', () => {
  it('assigns and commits a member with no plan', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, 'Solo');
    const res = await post(`/membership-plans/${planId}/assign`, {
      member_ids: [memberId], owner_member_id: memberId, starts_at: '2026-01-01',
    });
    expect(res.status).toBe(201);
    expect((await commit(res.body.id)).status).toBe(200);
  });

  it('refuses the commit when a selected member already has one, and cancels nothing', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, 'Premium');
    const second = await createPlan(gymId, 'Basic');
    const liveId = await assignLive(memberId, first, '2026-01-01');

    const assigned = await post(`/membership-plans/${second}/assign`, {
      member_ids: [memberId], owner_member_id: memberId, starts_at: '2026-10-01',
    });
    expect(assigned.status).toBe(201);
    const res = await commit(assigned.body.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(ACTIVE_PLAN_EXISTS);
    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(1);
    expect(rows.find((r: any) => r.id === liveId).status).toBe('active');
  });

  it('confirm: true replaces every selected member\'s plan in one transaction', async () => {
    const a = await createMember(gymId, 'Family A');
    const b = await createMember(gymId, 'Family B');
    const solo = await createPlan(gymId, 'Solo');
    const family = await createPlan(gymId, 'Family', '2');
    await createTestFamily(gymId, a, [b]);
    const aPlan = await assignLive(a, solo, '2026-01-01');
    const bPlan = await assignLive(b, solo, '2026-02-01');

    const assigned = await post(`/membership-plans/${family}/assign`, {
      member_ids: [a, b], owner_member_id: a, starts_at: '2026-10-01',
    });
    expect(assigned.status).toBe(201);

    const refused = await commit(assigned.body.id);
    expect(refused.status).toBe(409);
    // Both are named, so the gym weighs both cancellations at once.
    expect(refused.body.conflicts).toHaveLength(2);

    expect((await commit(assigned.body.id, { confirm: true })).status).toBe(200);
    for (const id of [aPlan, bPlan]) {
      const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [id]);
      expect(rows[0].status).toBe('superseded');
    }
  });

  it('covers a member who already has a live plan beside it (#2125)', async () => {
    const owner = await createMember(gymId, 'Cover Owner');
    const joiner = await createMember(gymId, 'Cover Joiner');
    const family = await createPlan(gymId, 'Cover Family', 'family');
    const solo = await createPlan(gymId, 'Cover Solo');
    const assigned = await post(`/membership-plans/${family}/assign`, {
      member_ids: [owner], owner_member_id: owner, starts_at: '2026-01-01',
    });
    expect(assigned.status).toBe(201);
    expect((await commit(assigned.body.id)).status).toBe(200);
    const joinersOwn = await assignLive(joiner, solo, '2026-02-01');

    const added = await post(`/user-memberships/${assigned.body.id}/members`, { member_id: joiner });
    expect(added.status).toBe(201);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [joinersOwn]);
    expect(rows[0].status).toBe('active');
  });

  it("on_conflict: 'add' commits the second plan beside the first and keeps both billing (#2125 stage 13)", async () => {
    const memberId = await createMember(gymId, 'Add Alongside');
    const first = await createPlan(gymId, 'Add First');
    const second = await createPlan(gymId, 'Add Second');
    for (const [planId, price] of [[first, 50], [second, 30]] as const) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, planId, price]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    const live = await assignLive(memberId, first, '2026-01-01');
    const draft = await assignDraft(memberId, second, '2026-03-01');

    expect((await commit(draft)).status).toBe(409);
    const added = await commit(draft, { on_conflict: 'add' });
    expect(added.status).toBe(200);

    // Both assignments stay live: nothing was cancelled.
    const rows = await assignmentsOf(memberId);
    expect(liveRows(rows)).toHaveLength(2);
    const { rows: old } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [live]);
    expect(old[0].status).toBe('active');

    // One active version holds both plans; the first one is carried as an inherited copy.
    const { rows: sets } = await db.query<any>(
      "SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    expect(sets).toHaveLength(1);
    const { rows: snaps } = await db.query<any>(
      `SELECT s.membership_plan_id, ${planSnapshotInheritedSql('s', 'j.product_set_id')} AS is_inherited, s.anchor_plan_snapshot_id
         FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? ORDER BY j.id`,
      [sets[0].id]);
    expect(snaps.map((r: any) => Number(r.membership_plan_id)).sort()).toEqual([first, second].sort());
    const carried = snaps.find((r: any) => Number(r.membership_plan_id) === first);
    expect(Number(carried.is_inherited)).toBe(1);
    expect(Number(carried.anchor_plan_snapshot_id)).toBe(live);

    // The superseded version's future charges were regenerated for both plans, not lost.
    const { rows: billed } = await db.query<any>(
      `SELECT DISTINCT bl.item_name FROM billing_events be JOIN billing_event_lines bl ON bl.billing_event_id = be.id
        WHERE be.product_set_id = ? AND be.event_type = 'charge_created' AND bl.kind = 'membership_fee'`, [sets[0].id]);
    expect(billed.map((r: any) => String(r.item_name).replace(/-\d+-\w+$/, '')).sort()).toEqual(['Add First', 'Add Second']);
  });

  it("Save & Pay with 'add' asks only for the added plan, and the payment activates both (#2125 stage 14)", async () => {
    const memberId = await createMember(gymId, 'Add Pay');
    const first = await createPlan(gymId, 'Pay First');
    const second = await createPlan(gymId, 'Pay Second');
    for (const [planId, price] of [[first, 50], [second, 30]] as const) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, planId, price]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    const live = await assignLive(memberId, first, '2026-01-01');
    // The second plan starts on a date the first one also bills on, which is where a naive charge doubles up.
    const draft = await assignDraft(memberId, second, '2026-03-01');

    const submitted = await post(`/user-memberships/${draft}/save-and-pay`, { on_conflict: 'add' });
    expect(submitted.status).toBe(200);
    const { rows: pending } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [draft]);
    expect(pending[0].status).toBe('pending_payment');
    const { rows: initial } = await db.query<any>(
      `SELECT be.amount, be.product_set_id FROM billing_events be
        JOIN product_sets ps ON ps.id = be.product_set_id
       WHERE ${productSetOfLegacyAssignmentSql('?', 'ps')} AND be.event_type = 'payment_recorded'`, [draft]);
    expect(initial).toHaveLength(1);
    // #3762: the back-dated added plan owes its own €30 for every month elapsed since 1 March
    // (its start included, a period starting today excluded), never the running plan's €50.
    const today = new Date().toISOString().slice(0, 10);
    let elapsed = 0;
    for (let m = 2; ; m++) {
      const d = new Date(Date.UTC(2026, m, 1)).toISOString().slice(0, 10);
      if (d > today || (d === today && d !== '2026-03-01')) break;
      elapsed++;
    }
    expect(Number(initial[0].amount)).toBe(30 * elapsed);

    // The first plan is untouched while the payment is outstanding.
    const { rows: still } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [live]);
    expect(still[0].status).toBe('active');

    const paid = await post(`/user-memberships/${draft}/record-payment`, {});
    expect(paid.status).toBeLessThan(300);
    expect(liveRows(await assignmentsOf(memberId))).toHaveLength(2);
    const { rows: sets } = await db.query<any>(
      "SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    expect(sets).toHaveLength(1);
    const { rows: snaps } = await db.query<any>('SELECT COUNT(*) AS n FROM plan_snapshots WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)', [sets[0].id]);
    expect(Number(snaps[0].n)).toBe(2);
  });

  it("a recurring service of the running plan is counted once after an Add (#2125 stage 15)", async () => {
    const memberId = await createMember(gymId, 'Add Service Once');
    const first = await createPlan(gymId, 'Svc First');
    const second = await createPlan(gymId, 'Svc Second');
    for (const planId of [first, second]) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    const { insertId: serviceId } = await db.query(
      'INSERT INTO professional_services (gym_id, name, is_system) VALUES (?, ?, 0)', [gymId, `PS-${Date.now()}`]);
    await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`, [gymId, serviceId]);
    const { insertId: productId } = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system, units)
       VALUES (?, ?, 'sessions', 10, 'EUR', 'month', 'active', 'available', 0, 5)`, [gymId, `Pack-${Date.now()}`]);
    await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)', [gymId, productId, serviceId]);

    await assignLive(memberId, first, '2026-01-01');
    const { rows: active } = await db.query<any>("SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    await legacyProductInsert(`INSERT INTO member_products_recurrent_snapshot (gym_id, product_set_id, product_id, quantity, starts_at,
         item_name, item_type, unit_price, item_billing_frequency, currency)
       VALUES (?, ?, ?, 1, '2026-01-01', 'Pack', 'sessions', 10, 'month', 'EUR')`, [gymId, active[0].id, productId]);
    const before = (await loadMemberProfessionalServiceGrants(gymId, memberId)).filter((g) => g.kind === 'membership_service');
    expect(before).toHaveLength(1);

    const draft = await assignDraft(memberId, second, '2026-03-01');
    expect((await commit(draft, { on_conflict: 'add' })).status).toBe(200);

    const after = (await loadMemberProfessionalServiceGrants(gymId, memberId)).filter((g) => g.kind === 'membership_service');
    expect(after).toHaveLength(1);
    expect(Number(after[0].sessions)).toBe(5);
  });

  it("Replace after an Add replaces every live plan, and only the new one keeps billing (#2125 stage 15)", async () => {
    const memberId = await createMember(gymId, 'Replace After Add');
    const [a, b, c] = [await createPlan(gymId, 'Rep A'), await createPlan(gymId, 'Rep B'), await createPlan(gymId, 'Rep C')];
    for (const planId of [a, b, c]) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, 20, '2020-01-01', 'active')`, [gymId, planId]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    await assignLive(memberId, a, '2026-01-01');
    expect((await commit(await assignDraft(memberId, b, '2026-02-01'), { on_conflict: 'add' })).status).toBe(200);
    expect(liveRows(await assignmentsOf(memberId))).toHaveLength(2);

    const third = await assignDraft(memberId, c, '2026-04-01');
    expect((await commit(third)).status).toBe(409);
    expect((await commit(third, { on_conflict: 'replace' })).status).toBe(200);

    const live = liveRows(await assignmentsOf(memberId));
    expect(live).toHaveLength(1);
    const { rows: sets } = await db.query<any>(
      "SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    expect(sets).toHaveLength(1);
    const { rows: snaps } = await db.query<any>('SELECT membership_plan_id FROM plan_snapshots WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)', [sets[0].id]);
    expect(snaps.map((r: any) => Number(r.membership_plan_id))).toEqual([c]);
    const { rows: billed } = await db.query<any>(
      `SELECT DISTINCT bl.item_name FROM billing_events be JOIN billing_event_lines bl ON bl.billing_event_id = be.id
        WHERE be.product_set_id = ? AND be.event_type = 'charge_created' AND bl.kind = 'membership_fee'`, [sets[0].id]);
    expect(billed.map((r: any) => String(r.item_name).replace(/-\d+-\w+$/, ''))).toEqual(['Rep C']);
  });

  it("Assign New Plan from one row replaces only that plan, and the others keep billing (#2125 stage 20)", async () => {
    const memberId = await createMember(gymId, 'Replace One');
    const [a, b, c] = [await createPlan(gymId, 'One A'), await createPlan(gymId, 'One B'), await createPlan(gymId, 'One C')];
    for (const planId of [a, b, c]) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, 20, '2020-01-01', 'active')`, [gymId, planId]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    const umA = await assignLive(memberId, a, '2026-01-01');
    const umB = await (async () => {
      const draft = await assignDraft(memberId, b, '2026-02-01');
      expect((await commit(draft, { on_conflict: 'add' })).status).toBe(200);
      return draft;
    })();
    expect(liveRows(await assignmentsOf(memberId))).toHaveLength(2);

    // "Assign New Plan" raised from B's row: its successor remembers it replaces B.
    const created = await post(`/user-memberships/${umB}/assign-new-plan`, { membership_plan_id: c, starts_at: '2026-04-01' });
    expect(created.status).toBe(201);
    const { rows: remembered } = await db.query<any>(
      `SELECT replaces_user_membership_id AS r FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [created.body.id]);
    expect(Number(remembered[0].r)).toBe(umB);

    // The dialog names only the plan it would cancel.
    const asked = await commit(created.body.id);
    expect(asked.status).toBe(409);
    expect(asked.body.conflicts.map((x: any) => x.id)).toEqual([umB]);

    expect((await commit(created.body.id, { on_conflict: 'replace' })).status).toBe(200);

    const rows = await assignmentsOf(memberId);
    const { rows: statuses } = await db.query<any>(
      `SELECT id, status FROM ${TEST_ASSIGNMENTS} um WHERE id IN (?, ?, ?)`, [umA, umB, created.body.id]);
    const byId = Object.fromEntries(statuses.map((r: any) => [r.id, r.status]));
    expect(byId[umA]).toBe('active');
    expect(byId[umB]).toBe('superseded');
    expect(byId[created.body.id]).toBe('active');
    expect(liveRows(rows)).toHaveLength(2);

    const { rows: sets } = await db.query<any>(
      "SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
    expect(sets).toHaveLength(1);
    const { rows: snaps } = await db.query<any>('SELECT membership_plan_id FROM plan_snapshots WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)', [sets[0].id]);
    expect(snaps.map((r: any) => Number(r.membership_plan_id)).sort()).toEqual([a, c].sort());
    const { rows: billed } = await db.query<any>(
      `SELECT DISTINCT bl.item_name FROM billing_events be JOIN billing_event_lines bl ON bl.billing_event_id = be.id
        WHERE be.product_set_id = ? AND be.event_type = 'charge_created' AND bl.kind = 'membership_fee'`, [sets[0].id]);
    expect(billed.map((r: any) => String(r.item_name).replace(/-\d+-\w+$/, '')).sort()).toEqual(['One A', 'One C']);
  });

  it("the replace target is read from the Draft's plan snapshot, not the legacy row (#2125 M6b-35)", async () => {
    const memberId = await createMember(gymId, 'Replace Target Snapshot');
    const [a, b, c] = [await createPlan(gymId, 'Tgt A'), await createPlan(gymId, 'Tgt B'), await createPlan(gymId, 'Tgt C')];
    for (const planId of [a, b, c]) {
      await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                      VALUES (?, ?, 20, '2020-01-01', 'active')`, [gymId, planId]);
      await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                      VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    }
    const umA = await assignLive(memberId, a, '2026-01-01');
    const umB = await assignDraft(memberId, b, '2026-02-01');
    expect((await commit(umB, { on_conflict: 'add' })).status).toBe(200);

    const created = await post(`/user-memberships/${umB}/assign-new-plan`, { membership_plan_id: c, starts_at: '2026-04-01' });
    expect(created.status).toBe(201);
    // assign-new-plan writes the target on the Draft's own snapshot, as the anchor of B.
    const { rows: anchorB } = await db.query<any>(
      'SELECT MIN(id) AS id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [gymId, umB]);
    const { rows: draftSnap } = await db.query<any>(
      'SELECT replaces_assignment_id AS r FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?',
      [gymId, created.body.id]);
    expect(draftSnap.map((r: any) => Number(r.r))).toEqual([Number(anchorB[0].id)]);

    // The legacy column no longer decides: with it cleared, the commit still names B alone.
    await testAssignmentWrite('UPDATE user_memberships SET replaces_user_membership_id = NULL WHERE id = ?', [created.body.id], { mirror: false });
    const asked = await commit(created.body.id);
    expect(asked.status).toBe(409);
    expect(asked.body.conflicts.map((x: any) => x.id)).toEqual([umB]);
    expect((await commit(created.body.id, { on_conflict: 'replace' })).status).toBe(200);
    const { rows: statuses } = await db.query<any>(
      `SELECT id, status FROM ${TEST_ASSIGNMENTS} um WHERE id IN (?, ?)`, [umA, umB]);
    const byId = Object.fromEntries(statuses.map((r: any) => [r.id, r.status]));
    expect(byId[umA]).toBe('active');
    expect(byId[umB]).toBe('superseded');
  });

  it("on_conflict: 'replace' is the same as confirm: true (#2125)", async () => {
    const memberId = await createMember(gymId, 'Replace Alias');
    const first = await createPlan(gymId, 'Rep First');
    const second = await createPlan(gymId, 'Rep Second');
    await assignLive(memberId, first, '2026-01-01');
    const draft = await assignDraft(memberId, second, '2026-03-01');
    expect((await commit(draft, { on_conflict: 'replace' })).status).toBe(200);
    expect(liveRows(await assignmentsOf(memberId))).toHaveLength(1);
  });

  it('a covered member of a family plan already has a plan (#956 Q4)', async () => {
    const owner = await createMember(gymId, 'Owner');
    const coMember = await createMember(gymId, 'Co-member');
    const family = await createPlan(gymId, 'Family', '2');
    const solo = await createPlan(gymId, 'Solo');
    await createTestFamily(gymId, owner, [coMember]);
    const assigned = await post(`/membership-plans/${family}/assign`, {
      member_ids: [owner, coMember], owner_member_id: owner, starts_at: '2026-01-01',
    });
    expect(assigned.status).toBe(201);
    expect((await commit(assigned.body.id)).status).toBe(200);

    // The co-member owns no `user_memberships` row at all — the conflict is
    // found through `user_membership_members`, which is the whole point of Q4.
    const draftId = await assignDraft(coMember, solo, '2026-10-01');
    const res = await commit(draftId);
    expect(res.status).toBe(409);
    expect(res.body.current_plan.id).toBe(assigned.body.id);
    expect(res.body.current_plan.owner_member_id).toBe(owner);
    expect(res.body.current_plan.blocked_member_id).toBe(coMember);
  });
});

/** #1325 PR 3 (A4): a status transition is an audit row, not a ledger row. */
async function statusChangeRows(gymId: string, umId: number): Promise<Array<{ previous_status: string | null; new_status: string }>> {
  const { rows } = await db.query<any>(
    `SELECT previous_values, new_values FROM audit_logs
      WHERE gym_id = ? AND entity_type = 'user_membership' AND entity_id = ? AND action = 'status_change'
      ORDER BY id ASC`,
    [gymId, String(umId)],
  );
  const parse = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v) ?? {};
  return rows.map((r: any) => ({ previous_status: parse(r.previous_values).status ?? null, new_status: parse(r.new_values).status }));
}
