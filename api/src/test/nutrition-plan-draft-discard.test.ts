import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// #4665: Edit on an Assigned Nutrition Plan, then Cancel without a change, hard-deletes the
// edit session's Draft — no row, no content, no translation and no audit entry remains — and
// leaves the plan it was opened from exactly as it was. A Draft that holds a change is kept.

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('discarding an unchanged Assigned Nutrition Plan draft (#4665)', () => {
  let gymId: string;
  let otherGymId: string;
  let memberId: number;
  const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  /** An Active plan effective before today (edited through a Draft), with one day, one meal-less restriction-free tree and an es name. */
  async function activePlan(name: string): Promise<number> {
    const ins = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, description, status, start_date)
       VALUES (?, ?, ?, 'Five meals', 'active', CURRENT_DATE - INTERVAL 7 DAY)`,
      [gymId, memberId, name],
    );
    await db.query('INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, 1, 0)', [gymId, ins.insertId]);
    await db.query("INSERT INTO member_nutrition_plan_translations (member_nutrition_plan_id, locale, name) VALUES (?, 'es', ?)", [ins.insertId, `${name} es`]);
    return ins.insertId;
  }

  async function auditRows(planId: number): Promise<number> {
    const { rows } = await db.query<any>(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE gym_id = ? AND entity_type = 'member_nutrition_plan' AND entity_id = ?",
      [gymId, String(planId)],
    );
    return Number(rows[0].n);
  }

  /** recordAudit writes after the response; wait for the Draft's creation entry before discarding it. */
  async function waitForAudit(planId: number): Promise<void> {
    for (let i = 0; i < 50 && (await auditRows(planId)) === 0; i++) await new Promise((r) => setTimeout(r, 20));
  }

  beforeAll(async () => {
    gymId = await createTestGym('Nutrition Draft Discard Gym');
    otherGymId = await createTestGym('Nutrition Draft Discard Other Gym');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
    const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Discard Member', `ndd-${Date.now()}@test.com`]);
    memberId = m.insertId;
  });

  it('hard-deletes an unchanged Draft with its content, translations and audit entries, and leaves the plan intact', async () => {
    const planId = await activePlan('Cut');
    const draft = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(draft.status).toBe(201);
    const draftId = draft.body.id as number;
    await waitForAudit(draftId);
    expect(await auditRows(draftId)).toBeGreaterThan(0);

    const res = await auth(request.post(`/member-nutrition-plans/${draftId}/discard-draft`));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ discarded: true });

    const { rows: planRows } = await db.query<any>('SELECT id FROM member_nutrition_plans WHERE id = ?', [draftId]);
    expect(planRows).toHaveLength(0); // not soft-deleted: gone
    const { rows: dayRows } = await db.query<any>('SELECT id FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ?', [draftId]);
    expect(dayRows).toHaveLength(0);
    const { rows: trRows } = await db.query<any>('SELECT locale FROM member_nutrition_plan_translations WHERE member_nutrition_plan_id = ?', [draftId]);
    expect(trRows).toHaveLength(0);
    expect(await auditRows(draftId)).toBe(0);

    const orig = await auth(request.get(`/member-nutrition-plans/${planId}`));
    expect(orig.status).toBe(200);
    expect(orig.body.status).toBe('active');
    expect(orig.body.name).toBe('Cut');
    expect(orig.body.description).toBe('Five meals');
    expect(Number(orig.body.day_count)).toBe(1);
    const { rows: origTr } = await db.query<any>('SELECT name FROM member_nutrition_plan_translations WHERE member_nutrition_plan_id = ?', [planId]);
    expect(origTr.map((r: any) => r.name)).toEqual(['Cut es']);

    // The list no longer shows it, and the next Edit starts a fresh Draft rather than resuming one.
    const list = await auth(request.get('/member-nutrition-plans?status=draft'));
    expect((list.body as any[]).some((p) => p.id === draftId)).toBe(false);
    const again = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(draftId);
  });

  it('keeps a Draft whose content changed, and the next Edit resumes it', async () => {
    const planId = await activePlan('Bulk');
    const draftId = (await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`))).body.id as number;
    expect((await auth(request.post(`/member-nutrition-plans/${draftId}/days`)).send({ weekday: 3 })).status).toBe(201);

    const res = await auth(request.post(`/member-nutrition-plans/${draftId}/discard-draft`));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ discarded: false });
    const kept = await auth(request.get(`/member-nutrition-plans/${draftId}`));
    expect(kept.body.status).toBe('draft');
    expect(Number(kept.body.day_count)).toBe(2);
    const resumed = await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`));
    expect(resumed.status).toBe(200);
    expect(resumed.body.id).toBe(draftId);
  });

  it('keeps a Draft whose texts changed, in the base language or a translation', async () => {
    const planId = await activePlan('Lean');
    const draftId = (await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`))).body.id as number;
    await db.query("UPDATE member_nutrition_plan_translations SET name = 'Magro' WHERE member_nutrition_plan_id = ? AND locale = 'es'", [draftId]);
    expect((await auth(request.post(`/member-nutrition-plans/${draftId}/discard-draft`))).body).toEqual({ discarded: false });

    const planId2 = await activePlan('Tone');
    const draftId2 = (await auth(request.post(`/member-nutrition-plans/${planId2}/edit-draft`))).body.id as number;
    expect((await auth(request.put(`/member-nutrition-plans/${draftId2}`)).send({ name: 'Tone v2' })).status).toBe(200);
    expect((await auth(request.post(`/member-nutrition-plans/${draftId2}/discard-draft`))).body).toEqual({ discarded: false });
    expect((await auth(request.get(`/member-nutrition-plans/${draftId2}`))).body.status).toBe('draft');
  });

  it('refuses anything but an edit-session Draft, and never touches the plan itself', async () => {
    const planId = await activePlan('Keep');
    const res = await auth(request.post(`/member-nutrition-plans/${planId}/discard-draft`));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('not_a_version_draft');
    const plain = await db.query(
      "INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'New draft', 'draft', CURRENT_DATE)",
      [gymId, memberId],
    );
    expect((await auth(request.post(`/member-nutrition-plans/${plain.insertId}/discard-draft`))).status).toBe(409);
    expect((await auth(request.get(`/member-nutrition-plans/${planId}`))).body.status).toBe('active');
    expect((await auth(request.get(`/member-nutrition-plans/${plain.insertId}`))).body.status).toBe('draft');
  });

  it('is tenant scoped and refuses an unauthenticated request', async () => {
    const planId = await activePlan('Scoped');
    const draftId = (await auth(request.post(`/member-nutrition-plans/${planId}/edit-draft`))).body.id as number;
    expect((await auth(request.post(`/member-nutrition-plans/${draftId}/discard-draft`), otherGymId)).status).toBe(404);
    expect((await request.post(`/member-nutrition-plans/${draftId}/discard-draft`)).status).toBe(401);
    expect((await auth(request.get(`/member-nutrition-plans/${draftId}`))).body.status).toBe('draft');
  });
});
