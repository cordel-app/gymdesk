import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('assigned nutrition plan versions (#1970)', () => {
  let gymId: string;
  let otherGymId: string;
  let memberId: number;
  let planId: number;
  const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  beforeAll(async () => {
    gymId = await createTestGym('Nutrition Versions Gym');
    otherGymId = await createTestGym('Nutrition Versions Other Gym');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'N Member', ?)`, [gymId, `nv-${Date.now()}@test.com`]);
    memberId = m.insertId;
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Cut', 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId],
    );
    planId = ins.insertId;
    await db.query(`INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, 1, 0)`, [gymId, planId]);
  });

  it('edit-draft copies the plan and leaves the original untouched; repeating returns the same draft', async () => {
    const res = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.name).toBe('Cut');
    expect(Number(res.body.day_count)).toBe(1);
    const again = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(res.body.id);
    const orig = await auth(request.get(`/member-nutrition-plans/${planId}`));
    expect(orig.body.status).toBe('active');
    expect(orig.body.name).toBe('Cut');
    expect((await auth(request.post(`/member-nutrition-plans/${res.body.id}/complete`))).status).toBe(409);
  });

  it('is tenant scoped and unauthenticated requests are refused', async () => {
    expect((await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`), otherGymId)).status).toBe(404);
    expect((await request.post(`/member-nutrition-plans/${planId}/edit-draft`)).status).toBe(401);
  });

  it('publish-version ends the old version and activates the draft once', async () => {
    const { rows } = await db.query('SELECT id FROM member_nutrition_plans WHERE draft_of_plan_id = ?', [planId]);
    const draftId = rows[0].id;
    // #3870: a version is created only when the content changed.
    expect((await auth(request.post(`/member-nutrition-plans/${draftId}/days`)).send({ weekday: 2 })).status).toBe(201);
    const res = await auth(request.post(`/member-nutrition-plans/${draftId}/publish-version`));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
    expect(res.body.end_date).toBeNull();
    expect(res.body.name).toBe('Cut'); // #3827: the dates live in start_date / end_date only
    expect(res.body.start_date).not.toBeNull();
    const orig = await auth(request.get(`/member-nutrition-plans/${planId}`));
    expect(orig.body.status).toBe('completed');
    expect(orig.body.name).toBe('Cut');
    expect(orig.body.end_date).not.toBeNull();
    expect((await auth(request.post(`/member-nutrition-plans/${draftId}/publish-version`))).status).toBe(409);
    expect((await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`))).status).toBe(409);
  });

  it('cancelling a draft (DELETE) leaves the original unchanged', async () => {
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Bulk', 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId],
    );
    const d = await auth(request.post(`/member-nutrition-plans/${ins.insertId}/edit-draft`));
    expect((await auth(request.delete(`/member-nutrition-plans/${d.body.id}`))).status).toBe(204);
    const orig = await auth(request.get(`/member-nutrition-plans/${ins.insertId}`));
    expect(orig.body.status).toBe('active');
    expect(orig.body.name).toBe('Bulk');
  });

  // #3405: an Active plan effective before today is an immutable snapshot.
  it('refuses a direct write to an Active plan effective before today and leaves it unchanged', async () => {
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Snap', 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId],
    );
    const id = ins.insertId;
    const day = await auth(request.post(`/member-nutrition-plans/${id}/days`)).send({ weekday: 2 });
    expect(day.status).toBe(409);
    expect(day.body.code).toBe('edit_as_version');
    const put = await auth(request.put(`/member-nutrition-plans/${id}`)).send({ name: 'Renamed' });
    expect(put.status).toBe(409);
    const got = await auth(request.get(`/member-nutrition-plans/${id}`));
    expect(got.body.name).toBe('Snap');
    expect(got.body.edit_mode).toBe('versioned');
    expect(Number(got.body.day_count)).toBe(0);
    // Completing it is not an edit of its content.
    expect((await auth(request.post(`/member-nutrition-plans/${id}/complete`))).status).toBe(200);
  });

  it('edits an Active plan that started today in place, without a Draft', async () => {
    const { rows: tz } = await db.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
    const { gymToday } = await import('../domain/workoutProgress');
    const today = gymToday(new Date(), tz[0]?.time_zone ?? 'Europe/Madrid');
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Fresh', 'active', ?)`,
      [gymId, memberId, today],
    );
    const id = ins.insertId;
    const got = await auth(request.get(`/member-nutrition-plans/${id}`));
    expect(got.body.edit_mode).toBe('in_place');
    const draft = await auth(request.post(`/member-nutrition-plans/${id}/edit-draft`));
    expect(draft.status).toBe(409);
    expect(draft.body.code).toBe('edit_in_place');
    const { rows: drafts } = await db.query<any>('SELECT id FROM member_nutrition_plans WHERE draft_of_plan_id = ?', [id]);
    expect(drafts).toHaveLength(0);
    expect((await auth(request.post(`/member-nutrition-plans/${id}/days`)).send({ weekday: 3 })).status).toBe(201);
    expect((await auth(request.put(`/member-nutrition-plans/${id}`)).send({ name: 'Fresh 2' })).body.name).toBe('Fresh 2');
  });

  it('a Draft stays editable and changing it leaves the Active plan and its dates alone', async () => {
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Keep', 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId],
    );
    const d = await auth(request.post(`/member-nutrition-plans/${ins.insertId}/edit-draft`));
    expect(d.status).toBe(201);
    expect((await auth(request.post(`/member-nutrition-plans/${d.body.id}/days`)).send({ weekday: 4 })).status).toBe(201);
    const orig = await auth(request.get(`/member-nutrition-plans/${ins.insertId}`));
    expect(orig.body.status).toBe('active');
    expect(orig.body.end_date).toBeNull();
    expect(Number(orig.body.day_count)).toBe(0);
  });
});

describe('metadata-only edits of an assigned nutrition plan create no version (#3870)', () => {
  let gymId: string;
  let memberId: number;
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  beforeAll(async () => {
    gymId = await createTestGym('Metadata Edit Nutrition Gym');
    await createTestMembership(gymId, 'admin');
    const m = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'MN Member', ?)`, [gymId, `mn-${Date.now()}@test.com`]);
    memberId = m.insertId;
  });

  async function activePlanWithDay(name: string): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, ?, 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId, name],
    );
    await db.query(`INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, 1, 0)`, [gymId, ins.insertId]);
    return ins.insertId;
  }

  it('a name, description and notes change updates the plan in place and discards the draft', async () => {
    const planId = await activePlanWithDay('Lean');
    const draft = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(draft.status).toBe(201);
    const put = await auth(request.put(`/member-nutrition-plans/${draft.body.id}`))
      .send({ name: 'Lean 2', description: 'Desc', member_notes: 'Drink water' });
    expect(put.status).toBe(200);

    const res = await auth(request.post(`/member-nutrition-plans/${draft.body.id}/activate`));
    expect(res.status).toBe(200);
    expect(res.body.updated_in_place).toBe(true);
    expect(res.body.id).toBe(planId);

    const { rows } = await db.query<any>('SELECT id, status, name, description, member_notes, end_date FROM member_nutrition_plans WHERE member_id = ?', [memberId]);
    expect(rows.find((r: any) => r.id === planId)).toMatchObject({
      status: 'active', name: 'Lean 2', description: 'Desc', member_notes: 'Drink water', end_date: null,
    });
    expect(rows.find((r: any) => r.id === draft.body.id).status).toBe('deleted');
  });

  it('a content change (with or without metadata) still creates a new version', async () => {
    const planId = await activePlanWithDay('Gain');
    const draft = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect((await auth(request.put(`/member-nutrition-plans/${draft.body.id}`)).send({ name: 'Gain 2' })).status).toBe(200);
    expect((await auth(request.post(`/member-nutrition-plans/${draft.body.id}/days`)).send({ weekday: 5 })).status).toBe(201);

    const res = await auth(request.post(`/member-nutrition-plans/${draft.body.id}/activate`));
    expect(res.status).toBe(200);
    expect(res.body.updated_in_place).toBeUndefined();
    expect(res.body.id).toBe(draft.body.id);
    const { rows } = await db.query<any>('SELECT status FROM member_nutrition_plans WHERE id = ?', [planId]);
    expect(rows[0].status).toBe('completed');
  });
});
