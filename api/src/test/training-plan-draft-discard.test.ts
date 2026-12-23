import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// #4666: Edit on an Assigned Training Plan, then Cancel without a change, hard-deletes the edit
// session's Draft — no row, no workout, no translation and no audit entry remains — and leaves the
// plan it was opened from exactly as it was. A Draft that holds a change is kept. Same rule as
// Assigned Nutrition Plans (#4665).

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('discarding an unchanged Assigned Training Plan draft (#4666)', () => {
  let gymId: string;
  let otherGymId: string;
  let memberId: number;
  let otherMemberId: number;
  const base = (member = memberId) => `/members/${member}/training-plans`;
  const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  /**
   * A plan effective before today with one workout (and its es name) and an es plan name. The
   * name carries a version suffix, as a plan that was itself published as a version does.
   */
  async function plan(name: string, status: 'active' | 'completed' = 'active'): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, description, status, start_date, end_date)
       VALUES (?, ?, ?, 'Three days', ?, CURRENT_DATE - INTERVAL 10 DAY, ${status === 'completed' ? 'CURRENT_DATE - INTERVAL 1 DAY' : 'NULL'})`,
      [gymId, memberId, `${name} [2026-01-01 - Open End]`, status],
    );
    const w = await db.query(
      'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, ?, 1, 0)',
      [gymId, ins.insertId, `${name} day 1`],
    );
    await db.query("INSERT INTO workout_translations (workout_id, locale, name) VALUES (?, 'es', ?)", [w.insertId, `${name} día 1`]);
    await db.query("INSERT INTO training_plan_translations (training_plan_id, locale, name) VALUES (?, 'es', ?)", [ins.insertId, `${name} es`]);
    return ins.insertId;
  }

  async function auditRows(planId: number): Promise<number> {
    const { rows } = await db.query<any>(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE gym_id = ? AND entity_type = 'training_plan' AND entity_id = ?",
      [gymId, String(planId)],
    );
    return Number(rows[0].n);
  }

  /** recordAudit writes after the response; wait for the Draft's creation entry before discarding it. */
  async function waitForAudit(planId: number): Promise<void> {
    for (let i = 0; i < 50 && (await auditRows(planId)) === 0; i++) await new Promise((r) => setTimeout(r, 20));
  }

  async function editDraft(planId: number): Promise<number> {
    const res = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(res.status).toBe(201);
    return res.body.id as number;
  }

  beforeAll(async () => {
    gymId = await createTestGym('Training Draft Discard Gym');
    otherGymId = await createTestGym('Training Draft Discard Other Gym');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
    const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Discard Member', `tdd-${Date.now()}@test.com`]);
    memberId = m.insertId;
    const o = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Other Member', `tdd-o-${Date.now()}@test.com`]);
    otherMemberId = o.insertId;
  });

  it('hard-deletes an unchanged Draft with its workouts, translations and audit entries, and leaves the plan intact', async () => {
    const planId = await plan('Strength');
    const draftId = await editDraft(planId);
    await waitForAudit(draftId);
    expect(await auditRows(draftId)).toBeGreaterThan(0);
    const { rows: draftWorkouts } = await db.query<any>('SELECT id FROM workouts WHERE training_plan_id = ?', [draftId]);
    expect(draftWorkouts).toHaveLength(1);

    const res = await auth(request.post(`${base()}/${draftId}/discard-draft`));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ discarded: true });

    const { rows: planRows } = await db.query<any>('SELECT id FROM member_training_plans WHERE id = ?', [draftId]);
    expect(planRows).toHaveLength(0); // not soft-deleted: gone
    const { rows: workoutRows } = await db.query<any>('SELECT id FROM workouts WHERE training_plan_id = ?', [draftId]);
    expect(workoutRows).toHaveLength(0);
    const { rows: wtRows } = await db.query<any>('SELECT workout_id FROM workout_translations WHERE workout_id = ?', [draftWorkouts[0].id]);
    expect(wtRows).toHaveLength(0);
    const { rows: trRows } = await db.query<any>('SELECT locale FROM training_plan_translations WHERE training_plan_id = ?', [draftId]);
    expect(trRows).toHaveLength(0);
    expect(await auditRows(draftId)).toBe(0);

    const orig = await auth(request.get(`${base()}/${planId}`));
    expect(orig.status).toBe(200);
    expect(orig.body.status).toBe('active');
    expect(orig.body.name).toBe('Strength [2026-01-01 - Open End]');
    expect(orig.body.description).toBe('Three days');
    expect(orig.body.workouts).toHaveLength(1);
    const { rows: origTr } = await db.query<any>('SELECT name FROM training_plan_translations WHERE training_plan_id = ?', [planId]);
    expect(origTr.map((r: any) => r.name)).toEqual(['Strength es']);

    // The list no longer shows it, and the next Edit starts a fresh Draft rather than resuming one.
    const list = await auth(request.get('/training-plans?limit=50'));
    expect((list.body.items as any[]).some((p) => p.id === draftId)).toBe(false);
    const again = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(draftId);
  });

  it('hard-deletes an unchanged Draft of a Completed plan too (#3547), leaving the Completed plan as it was', async () => {
    const planId = await plan('Past', 'completed');
    const draftId = await editDraft(planId);
    expect((await auth(request.post(`${base()}/${draftId}/discard-draft`))).body).toEqual({ discarded: true });
    const { rows } = await db.query<any>('SELECT id FROM member_training_plans WHERE id = ?', [draftId]);
    expect(rows).toHaveLength(0);
    const orig = await auth(request.get(`${base()}/${planId}`));
    expect(orig.body.status).toBe('completed');
    expect(orig.body.workouts).toHaveLength(1);
  });

  it('keeps a Draft whose content changed', async () => {
    const planId = await plan('Bulk');
    const draftId = await editDraft(planId);
    expect((await auth(request.post(`${base()}/${draftId}/workouts`)).send({ name: 'Day 2' })).status).toBe(201);

    const res = await auth(request.post(`${base()}/${draftId}/discard-draft`));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ discarded: false });
    const kept = await auth(request.get(`${base()}/${draftId}`));
    expect(kept.body.status).toBe('draft');
    expect(kept.body.workouts).toHaveLength(2);
    const resumed = await auth(request.post(`${base()}/${planId}/edit-draft`));
    expect(resumed.status).toBe(200);
    expect(resumed.body.id).toBe(draftId);
    const orig = await auth(request.get(`${base()}/${planId}`));
    expect(orig.body.workouts).toHaveLength(1);
  });

  it('keeps a Draft whose texts changed, in the base language or a translation', async () => {
    const planId = await plan('Lean');
    const draftId = await editDraft(planId);
    await db.query("UPDATE training_plan_translations SET name = 'Magro' WHERE training_plan_id = ? AND locale = 'es'", [draftId]);
    expect((await auth(request.post(`${base()}/${draftId}/discard-draft`))).body).toEqual({ discarded: false });

    const planId2 = await plan('Tone');
    const draftId2 = await editDraft(planId2);
    expect((await auth(request.put(`${base()}/${draftId2}`)).send({ name: 'Tone', description: 'Four days' })).status).toBe(200);
    expect((await auth(request.post(`${base()}/${draftId2}/discard-draft`))).body).toEqual({ discarded: false });
    expect((await auth(request.get(`${base()}/${draftId2}`))).body.status).toBe('draft');
  });

  it('refuses anything but an edit-session Draft, and never touches the plan itself', async () => {
    const planId = await plan('Keep');
    const res = await auth(request.post(`${base()}/${planId}/discard-draft`));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('not_a_version_draft');
    const plain = await db.query(
      "INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'New draft', 'draft', CURRENT_DATE)",
      [gymId, memberId],
    );
    expect((await auth(request.post(`${base()}/${plain.insertId}/discard-draft`))).status).toBe(409);
    expect((await auth(request.get(`${base()}/${planId}`))).body.status).toBe('active');
    expect((await auth(request.get(`${base()}/${plain.insertId}`))).body.status).toBe('draft');
  });

  it('is scoped to the gym and the member, and refuses an unauthenticated request', async () => {
    const planId = await plan('Scoped');
    const draftId = await editDraft(planId);
    expect((await auth(request.post(`${base()}/${draftId}/discard-draft`), otherGymId)).status).toBe(404);
    expect((await auth(request.post(`${base(otherMemberId)}/${draftId}/discard-draft`))).status).toBe(404);
    expect((await request.post(`${base()}/${draftId}/discard-draft`)).status).toBe(401);
    expect((await auth(request.get(`${base()}/${draftId}`))).body.status).toBe('draft');
  });
});
