import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { gymToday } from '../domain/workoutProgress';
import { previousDay } from '../domain/trainingPlanVersioning';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('assigned training plan versions (#1969)', () => {
  let gymId: string;
  let otherGymId: string;
  let memberId: number;
  let planId: number;
  const base = () => `/members/${memberId}/training-plans`;
  const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  beforeAll(async () => {
    gymId = await createTestGym('Plan Versions Gym');
    otherGymId = await createTestGym('Plan Versions Other Gym');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'V Member', ?)`, [gymId, `v-${Date.now()}@test.com`]);
    memberId = m.insertId;
    const ins = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Strength', 'active', CURRENT_DATE - INTERVAL 10 DAY)`,
      [gymId, memberId],
    );
    planId = ins.insertId;
    const w = await auth(request.post(`${base()}/${planId}/workouts`)).send({ name: 'Day 1' });
    expect(w.status).toBe(201);
  });

  it('edit-draft copies the plan and leaves the original untouched; repeating returns the same draft', async () => {
    const res = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.name).toBe('Strength');
    expect(res.body.workouts).toHaveLength(1);
    const again = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(res.body.id);
    const orig = await auth(request.get(`${base()}/${planId}`));
    expect(orig.body.status).toBe('active');
    expect(orig.body.name).toBe('Strength');
  });

  it('saving the header of a version draft keeps it a draft; only publish activates it (#1969 stage 2)', async () => {
    const { rows } = await db.query("SELECT id FROM member_training_plans WHERE draft_of_plan_id = ?", [planId]);
    const draftId = rows[0].id;
    const put = await auth(request.put(`${base()}/${draftId}`)).send({ name: 'Strength', description: 'edited' });
    expect(put.status).toBe(200);
    expect(put.body.status).toBe('draft');
    const bad = await auth(request.put(`${base()}/${draftId}`)).send({ status: 'active' });
    expect(bad.status).toBe(400); // #3477: status is never edited through PUT
    const list = await auth(request.get('/training-plans?limit=50'));
    const row = list.body.items.find((r: any) => r.id === draftId);
    expect(row.draft_of_plan_id).toBe(planId);
  });

  it('is tenant scoped and unauthenticated requests are refused', async () => {
    expect((await auth(request.post(`${base()}/${planId}/edit-draft`), otherGymId)).status).toBe(404);
    expect((await request.post(`${base()}/${planId}/edit-draft`)).status).toBe(401);
  });

  it('publish-version ends the old version and activates the draft once', async () => {
    const { rows } = await db.query("SELECT id FROM member_training_plans WHERE draft_of_plan_id = ?", [planId]);
    const draftId = rows[0].id;
    // #3870: a version is created only when the content changed.
    expect((await auth(request.post(`${base()}/${draftId}/workouts`)).send({ name: 'Day 2' })).status).toBe(201);
    // #4723: ending the current version needs the confirmation, here too.
    const refused = await auth(request.post(`${base()}/${draftId}/publish-version`));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('active_plan_exists');
    expect(refused.body.current_plan.id).toBe(planId);
    const res = await auth(request.post(`${base()}/${draftId}/publish-version`)).send({ confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
    expect(res.body.end_date).toBeNull();
    const { rows: dates } = await db.query(
      "SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, (SELECT DATE_FORMAT(end_date, '%Y-%m-%d') FROM member_training_plans WHERE id = ?) AS prev_end FROM member_training_plans WHERE id = ?",
      [planId, draftId],
    );
    // "Today" is the gym's day (Europe/Madrid by default), not the database's: between 23:00 and
    // 24:00 UTC the two differ, which made this assertion fail for an hour every night.
    const today = gymToday(new Date(), 'Europe/Madrid');
    expect(dates[0].s).toBe(today);
    expect(dates[0].prev_end).toBe(previousDay(today));
    // #4748: the dates live in start_date / end_date only; neither version is renamed.
    expect(res.body.name).toBe('Strength');
    expect(res.body.previous_plan_name).toBe('Strength');
    const orig = await auth(request.get(`${base()}/${planId}`));
    expect(orig.body.status).toBe('completed');
    expect(orig.body.name).toBe('Strength');
    expect((await auth(request.post(`${base()}/${draftId}/publish-version`))).status).toBe(409);
    // #3547: the completed version is edited through a Draft copy, never reopened.
    expect((await auth(request.post(`${base()}/${planId}/edit-draft`))).status).toBe(201);
  });
});

describe('same-day edit of an assigned training plan (#3409)', () => {
  let gymId: string;
  let memberId: number;
  const base = () => `/members/${memberId}/training-plans`;
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  beforeAll(async () => {
    gymId = await createTestGym('Same Day Edit Gym');
    await createTestMembership(gymId, 'admin');
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'S Member', ?)`, [gymId, `s-${Date.now()}@test.com`]);
    memberId = m.insertId;
  });

  async function activePlan(startDate: string): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Today Plan', 'active', ?)`,
      [gymId, memberId, startDate],
    );
    return ins.insertId;
  }

  it('edits a plan that started on the gym\'s today in place: no draft, nothing ended or renamed', async () => {
    const { rows: g } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
    const today = gymToday(new Date(), g[0].time_zone ?? 'Europe/Madrid');
    const planId = await activePlan(today);
    const res = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(planId);
    expect(res.body.status).toBe('active');
    expect(res.body.draft_of_plan_id ?? null).toBeNull();
    const { rows: drafts } = await db.query('SELECT id FROM member_training_plans WHERE draft_of_plan_id = ?', [planId]);
    expect(drafts).toHaveLength(0);

    // Saving goes through the ordinary PUT and keeps the plan the same active version.
    const put = await auth(request.put(`${base()}/${planId}`)).send({ name: 'Today Plan', description: 'tweaked', status: 'active' });
    expect(put.status).toBe(200);
    const { rows } = await db.query(
      "SELECT status, name, description, end_date, DATE_FORMAT(start_date, '%Y-%m-%d') AS s FROM member_training_plans WHERE id = ?",
      [planId],
    );
    expect(rows[0]).toMatchObject({ status: 'active', name: 'Today Plan', description: 'tweaked', end_date: null, s: today });
  });

  it('keeps the draft workflow for a plan that started yesterday in the gym\'s time zone', async () => {
    const { rows: g } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
    const yesterday = previousDay(gymToday(new Date(), g[0].time_zone ?? 'Europe/Madrid'));
    const planId = await activePlan(yesterday);
    const res = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.draft_of_plan_id).toBe(planId);
  });
});

describe('metadata-only edits of an assigned training plan create no version (#3870)', () => {
  let gymId: string;
  let memberId: number;
  const base = () => `/members/${memberId}/training-plans`;
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  beforeAll(async () => {
    gymId = await createTestGym('Metadata Edit Training Gym');
    await createTestMembership(gymId, 'admin');
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'M Member', ?)`, [gymId, `mt-${Date.now()}@test.com`]);
    memberId = m.insertId;
  });

  async function activePlanWithWorkout(name: string): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, ?, 'active', CURRENT_DATE - INTERVAL 10 DAY)`,
      [gymId, memberId, name],
    );
    const w = await auth(request.post(`${base()}/${ins.insertId}/workouts`)).send({ name: 'Day 1' });
    expect(w.status).toBe(201);
    return ins.insertId;
  }

  it('a name and description change updates the plan in place and discards the draft', async () => {
    const planId = await activePlanWithWorkout('Meta');
    const draft = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(draft.status).toBe(201);
    expect((await auth(request.put(`${base()}/${draft.body.id}`)).send({ name: 'Meta Renamed', description: 'Notes' })).status).toBe(200);

    const res = await auth(request.post(`${base()}/${draft.body.id}/activate`));
    expect(res.status).toBe(200);
    expect(res.body.updated_in_place).toBe(true);
    expect(res.body.id).toBe(planId);

    const { rows } = await db.query<any>('SELECT id, status, name, description, end_date FROM member_training_plans WHERE member_id = ? ORDER BY id', [memberId]);
    const plan = rows.find((r: any) => r.id === planId);
    expect(plan).toMatchObject({ status: 'active', name: 'Meta Renamed', description: 'Notes', end_date: null });
    expect(rows.find((r: any) => r.id === draft.body.id).status).toBe('deleted');
    expect(rows.filter((r: any) => r.status === 'active')).toHaveLength(1);
  });

  it('a content change (with or without metadata) still creates a new version', async () => {
    const planId = await activePlanWithWorkout('Mixed');
    const draft = await auth(request.post(`${base()}/${planId}/edit-draft`));
    const workoutId = draft.body.workouts[0].id;
    expect((await auth(request.put(`${base()}/${draft.body.id}`)).send({ name: 'Mixed 2' })).status).toBe(200);
    const block = await auth(request.post(`${base()}/${draft.body.id}/workouts/${workoutId}/blocks`)).send({ name: 'Warm-up', type: 'Standard' });
    expect(block.status).toBe(201);

    const res = await auth(request.post(`${base()}/${draft.body.id}/activate`)).send({ confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.updated_in_place).toBeUndefined();
    expect(res.body.id).toBe(draft.body.id);
    expect(res.body.status).toBe('active');
    const { rows } = await db.query<any>('SELECT status FROM member_training_plans WHERE id = ?', [planId]);
    expect(rows[0].status).toBe('completed');
  });
});

describe('publishing a version never renames the plan (#4748)', () => {
  let gymId: string;
  let memberId: number;
  const base = () => `/members/${memberId}/training-plans`;
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  const today = () => gymToday(new Date(), 'Europe/Madrid');

  beforeAll(async () => {
    gymId = await createTestGym('Version Names Gym');
    await createTestMembership(gymId, 'admin');
  });

  beforeEach(async () => {
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'N Member', ?)`, [gymId, `vn-${Date.now()}-${Math.random()}@test.com`]);
    memberId = m.insertId;
  });

  async function activePlan(name: string): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, ?, 'active', '2026-01-01')`,
      [gymId, memberId, name],
    );
    return ins.insertId;
  }

  async function editDraft(planId: number): Promise<number> {
    const draft = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(draft.status).toBe(201);
    return draft.body.id;
  }

  async function publishChanged(planId: number): Promise<number> {
    const draftId = await editDraft(planId);
    expect((await auth(request.post(`${base()}/${draftId}/workouts`)).send({ name: 'Another day' })).status).toBe(201);
    const res = await auth(request.post(`${base()}/${draftId}/publish-version`)).send({ confirm: true });
    expect(res.status).toBe(200);
    return draftId;
  }

  async function stored(planId: number) {
    const { rows } = await db.query<any>(
      `SELECT name, status, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
       FROM member_training_plans WHERE id = ?`,
      [planId],
    );
    return { ...rows[0] };
  }

  it('keeps the name over successive versions, the dates moving in their own fields', async () => {
    const first = await activePlan('Strength');
    const second = await publishChanged(first);
    expect(await stored(first)).toEqual({ name: 'Strength', status: 'completed', start_date: '2026-01-01', end_date: previousDay(today()) });
    expect(await stored(second)).toEqual({ name: 'Strength', status: 'active', start_date: today(), end_date: null });

    // A plan that started today is edited in place (#3409): age it so the next edit is a version too.
    await db.query("UPDATE member_training_plans SET start_date = '2026-02-01' WHERE id = ?", [second]);
    const third = await publishChanged(second);
    expect(await stored(second)).toEqual({ name: 'Strength', status: 'completed', start_date: '2026-02-01', end_date: previousDay(today()) });
    expect(await stored(third)).toEqual({ name: 'Strength', status: 'active', start_date: today(), end_date: null });
  });

  it('drops the suffix an earlier publication left on the plan, from both versions', async () => {
    const legacy = await activePlan('Strength [2026-01-01 - Open End]');
    const next = await publishChanged(legacy);
    expect((await stored(legacy)).name).toBe('Strength');
    expect((await stored(next)).name).toBe('Strength');
  });

  it('a metadata-only edit of a plan with an old suffix stores the name without it', async () => {
    const legacy = await activePlan('Strength [2026-01-01 - Open End]');
    const draftId = await editDraft(legacy);
    expect((await auth(request.put(`${base()}/${draftId}`)).send({ name: 'Strength', description: 'Notes' })).status).toBe(200);
    const res = await auth(request.post(`${base()}/${draftId}/publish-version`));
    expect(res.status).toBe(200);
    expect(res.body.updated_in_place).toBe(true);
    expect(await stored(legacy)).toEqual({ name: 'Strength', status: 'active', start_date: '2026-01-01', end_date: null });
  });
});
