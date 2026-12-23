import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { gymToday } from '../domain/workoutProgress';
import { activateDraftTrainingPlanTx } from '../api/training-plan-activation';
import { previousDay } from '../domain/trainingPlanVersioning';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

/**
 * #4723 / #4724: superseding a member's active Assigned Training Plan is explicit. Nothing changes
 * until it is confirmed, the unconfirmed plan stays a Draft, and the replacement always happens on
 * the gym's own today.
 */

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// UTC+14: for most of the UTC day this gym's date is not the database's.
const ZONE = 'Pacific/Kiritimati';

let gymId: string;
let memberId: number;
let today: string;

const post = (url: string, body: object = {}) =>
  request.post(url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
const activateUrl = (id: number) => `/members/${memberId}/training-plans/${id}/activate`;

async function insertPlan(name: string, status: string, start = '2026-01-10', createdAt = '2026-01-10 10:00:00'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO training_plans (gym_id, member_id, name, status, start_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'test', ?)`,
    [gymId, memberId, name, status, start, createdAt],
  );
  if (status === 'active') {
    const { insertId: mtpId } = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, training_plan_id, name, status, start_date, created_by) VALUES (?, ?, ?, ?, 'active', ?, 'test')`,
      [gymId, memberId, insertId, name, start],
    );
    await db.query('UPDATE members SET member_training_plan_id = ? WHERE id = ?', [mtpId, memberId]);
  }
  return insertId;
}

/** Everything a supersede may write: plans, assignment rows and the member's pointer. */
async function state() {
  const { rows: plans } = await db.query(
    `SELECT id, name, status, DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e
     FROM training_plans WHERE member_id = ? ORDER BY id`, [memberId]);
  const { rows: assignments } = await db.query(
    `SELECT id, training_plan_id AS plan, status, DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e
     FROM member_training_plans WHERE member_id = ? ORDER BY id`, [memberId]);
  const { rows: [member] } = await db.query('SELECT member_training_plan_id AS pointer FROM members WHERE id = ?', [memberId]);
  return { plans, assignments, pointer: member.pointer as number | null };
}

function expectSuperseded(s: Awaited<ReturnType<typeof state>>, oldIds: number[], newId: number) {
  for (const id of oldIds) {
    expect(s.plans.find((p: any) => p.id === id)).toMatchObject({ status: 'completed', e: previousDay(today) });
    expect(s.assignments.find((a: any) => a.plan === id)).toMatchObject({ status: 'completed', e: previousDay(today) });
  }
  expect(s.plans.filter((p: any) => p.status === 'active')).toMatchObject([{ id: newId, s: today, e: null }]);
  const active = s.assignments.filter((a: any) => a.status === 'active');
  expect(active).toMatchObject([{ plan: newId, s: today, e: null }]);
  expect(s.pointer).toBe(active[0].id);
}

beforeAll(async () => {
  gymId = await createTestGym('Supersede Gym');
  await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', [ZONE, gymId]);
  await createTestMembership(gymId, 'admin');
});

beforeEach(async () => {
  today = gymToday(new Date(), ZONE);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Supersede Member', `sup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`]);
  memberId = insertId;
});

describe('New Training Plan with an active plan (draft_if_active)', () => {
  it('creates a Draft, names the active plan and changes nothing else', async () => {
    const current = await insertPlan('Current', 'active');
    const before = await state();
    const res = await post('/training-plans', { member_id: memberId, name: 'Next', draft_if_active: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'draft', name: 'Next', current_plan: { id: current, name: 'Current' }, active_count: 1 });

    // Cancel sends nothing, so this is also the state after Cancel.
    const after = await state();
    expect(after.plans.filter((p: any) => p.id !== res.body.id)).toEqual(before.plans);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.pointer).toBe(before.pointer);
  });

  it('Accept completes the active plan yesterday and activates the Draft today, in the gym time zone', async () => {
    const current = await insertPlan('Current', 'active');
    const draft = await post('/training-plans', { member_id: memberId, name: 'Next', draft_if_active: true });
    const res = await post(activateUrl(draft.body.id), { confirm: true });
    expect(res.status).toBe(200);
    expectSuperseded(await state(), [current], draft.body.id);
  });

  it('keeps the content of a template in the Draft', async () => {
    const { insertId: wt } = await db.query("INSERT INTO workout_templates (gym_id, name) VALUES (?, 'Legs')", [gymId]);
    const { insertId: tpl } = await db.query("INSERT INTO training_plan_templates (gym_id, name, status) VALUES (?, 'Template', 'active')", [gymId]);
    await db.query('INSERT INTO training_plan_template_workouts (gym_id, training_plan_template_id, workout_template_id, position) VALUES (?, ?, ?, 1)', [gymId, tpl, wt]);
    await insertPlan('Current', 'active');
    const res = await post('/training-plans', { member_id: memberId, template_id: tpl, draft_if_active: true });
    expect(res.body).toMatchObject({ status: 'draft', name: 'Template' });
    const { rows } = await db.query('SELECT name FROM workouts WHERE training_plan_id = ?', [res.body.id]);
    expect(rows).toEqual([{ name: 'Legs' }]);
  });

  it('activates directly, from the gym today, when the member has no active plan', async () => {
    const res = await post('/training-plans', { member_id: memberId, name: 'Only', draft_if_active: true });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('active');
    expectSuperseded(await state(), [], res.body.id);
  });
});

describe('activating an existing Draft', () => {
  it('is refused without confirmation and leaves both plans as they were', async () => {
    const current = await insertPlan('Current', 'active');
    const draft = await insertPlan('Draft', 'draft');
    const before = await state();
    for (const body of [{}, { confirm: false }, { confirm: 'true' }]) {
      const res = await post(activateUrl(draft), body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'active_plan_exists', current_plan: { id: current, name: 'Current' }, active_count: 1 });
    }
    expect(await state()).toEqual(before);
    expect((await post(activateUrl(draft), { confirm: true })).status).toBe(200);
    expectSuperseded(await state(), [current], draft);
  });

  it('needs no confirmation when no plan is active', async () => {
    const draft = await insertPlan('Draft', 'draft');
    expect((await post(activateUrl(draft))).status).toBe(200);
    expectSuperseded(await state(), [], draft);
  });

  it('starts a Draft with a stored future start date today', async () => {
    const draft = await insertPlan('Future', 'draft', '2099-01-01');
    const preview = await request.get(`/members/${memberId}/training-plans/${draft}/activation`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(preview.body.start_date).toBe(today);
    expect((await post(activateUrl(draft))).status).toBe(200);
    expectSuperseded(await state(), [], draft);
  });

  it('names the latest of several active plans and completes them all', async () => {
    const latest = await insertPlan('Latest', 'active', '2026-02-01', '2026-02-01 10:00:00');
    const older = await insertPlan('Older', 'active', '2026-01-01', '2026-01-01 10:00:00');
    const draft = await insertPlan('Draft', 'draft');
    const refused = await post(activateUrl(draft));
    expect(refused.body).toMatchObject({ current_plan: { id: latest, name: 'Latest' }, active_count: 2 });
    expect((await post(activateUrl(draft), { confirm: true })).status).toBe(200);
    expectSuperseded(await state(), [latest, older], draft);
  });

  it('publishing a version completes any other active plan too', async () => {
    const source = await insertPlan('Source', 'active');
    const other = await insertPlan('Other', 'active');
    const draft = await post(`/members/${memberId}/training-plans/${source}/edit-draft`);
    await post(`/members/${memberId}/training-plans/${draft.body.id}/workouts`, { name: 'New day' });
    const refused = await post(activateUrl(draft.body.id));
    expect(refused.body).toMatchObject({ code: 'active_plan_exists', current_plan: { id: source }, active_count: 2 });
    expect((await post(activateUrl(draft.body.id), { confirm: true })).status).toBe(200);
    expectSuperseded(await state(), [source, other], draft.body.id);
  });

  it('never ends a plan before its own start: one started today ends today', async () => {
    const current = await insertPlan('Same day', 'active', today);
    const draft = await insertPlan('Draft', 'draft');
    expect((await post(activateUrl(draft), { confirm: true })).status).toBe(200);
    const s = await state();
    expect(s.plans.find((p: any) => p.id === current)).toMatchObject({ status: 'completed', e: today });
    expect(s.assignments.find((a: any) => a.plan === current)).toMatchObject({ status: 'completed', e: today });
  });

  it('is one transaction: a failure after it leaves every row as it was', async () => {
    await insertPlan('Current', 'active');
    const draft = await insertPlan('Draft', 'draft');
    const before = await state();
    await expect(db.transaction(async (tx) => {
      await activateDraftTrainingPlanTx(tx, {
        gymId, memberId: String(memberId), planId: String(draft), actor: 'test', today, confirm: true,
      });
      throw new Error('failure after the supersede');
    })).rejects.toThrow('failure after the supersede');
    expect(await state()).toEqual(before);
  });
});

describe('the start date of an activation', () => {
  it('refuses any day but the gym today on every route, writing nothing', async () => {
    const { insertId: tpl } = await db.query("INSERT INTO training_plan_templates (gym_id, name, status) VALUES (?, 'T', 'active')", [gymId]);
    const draft = await insertPlan('Draft', 'draft');
    const before = await state();
    for (const start_date of [previousDay(today), '2099-01-01', 'soon']) {
      for (const res of [
        await post('/training-plans', { member_id: memberId, name: 'X', start_date }),
        await post(`/training-plan-templates/${tpl}/assign`, { member_id: memberId, start_date }),
        await post(`/members/${memberId}/member-training-plans`, { name: 'X', start_date }),
        await post(activateUrl(draft), { start_date }),
      ]) {
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('start_date_not_today');
      }
    }
    expect(await state()).toEqual(before);
    expect((await post('/training-plans', { member_id: memberId, name: 'X', start_date: today })).status).toBe(201);
  });
});

describe('PATCH /members/:id/member-training-plans/:id', () => {
  it('does not reopen an ended assignment', async () => {
    const old = await insertPlan('Old', 'active');
    const draft = await insertPlan('Draft', 'draft');
    await post(activateUrl(draft), { confirm: true });
    const before = await state();
    const assignment = before.assignments.find((a: any) => a.plan === old)!;
    const res = await request.patch(`/members/${memberId}/member-training-plans/${assignment.id}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ status: 'active' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('status_not_editable');
    expect(await state()).toEqual(before);
  });
});
