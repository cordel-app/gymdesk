// #1850 — Import System Personal Goals: an import creates a gym-owned goal
// that records its template (gym creation seeds none since #4088), and
// `GET /personal-goals/base` + `POST /personal-goals/import` import templates
// without duplicates, without touching existing goals and without leaking
// across gyms.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  allocateTestBaseGoalId,
  createTestMembership,
  request,
} from './helpers';

const NAME_A = 'Import Test Goal Alpha';
const NAME_B = 'Import Test Goal Beta';
let baseA: number;
let baseB: number;

afterAll(async () => {
  await cleanupTestGyms();
  await db.query('DELETE FROM base_personal_goals WHERE id IN (?, ?)', [baseA, baseB]);
  await db.end();
});

const auth = (gym: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

describe('Import System Personal Goals', () => {
  let gymId: string;
  let otherGym: string;
  let readOnlyGym: string;

  beforeAll(async () => {
    const insert = async (name: string, value: number | null, unit: string | null) => {
      const insertId = await allocateTestBaseGoalId();
      await db.query(
        `INSERT INTO base_personal_goals (id, name, description, target_value, target_unit, target_type, created_by)
         VALUES (?, ?, 'Template description', ?, ?, 'relative', 'System')`,
        [insertId, name, value, unit],
      );
      await db.query(
        `INSERT INTO base_personal_goal_translations (base_personal_goal_id, locale, name, description)
         VALUES (?, 'es', ?, 'Descripción')`,
        [insertId, `${name} ES`],
      );
      return insertId;
    };
    baseA = await insert(NAME_A, 5, 'kg');
    baseB = await insert(NAME_B, null, null);

    gymId = await createTestGym('Import Goals Gym');
    await createTestMembership(gymId, 'admin');
    otherGym = await createTestGym('Import Goals Other Gym');
    await createTestMembership(otherGym, 'admin');
    readOnlyGym = await createTestGym('Import Goals Accountant Gym');
    await createTestMembership(readOnlyGym, 'accountant');
  });

  it('a new gym starts empty, and an import creates one gym-owned copy that is listed once (#4088)', async () => {
    const fresh = await createTestGym('Import Goals Fresh Gym');
    await createTestMembership(fresh, 'admin');
    const before = await request.get('/personal-goals?limit=200').set(auth(fresh));
    expect(before.status).toBe(200);
    expect(before.body.items).toEqual([]);

    const res = await request.post('/personal-goals/import').set(auth(fresh)).send({ base_personal_goal_ids: [baseA] });
    expect(res.status).toBe(200);
    const { rows } = await db.query<any>('SELECT * FROM personal_goals WHERE gym_id = ?', [fresh]);
    expect(rows).toHaveLength(1);
    const alpha = rows[0];
    expect(alpha).toMatchObject({ name: NAME_A, gym_id: fresh, base_personal_goal_id: baseA, slug: null, target_unit: 'kg', target_type: 'relative', status: 'active' });
    expect(Number(alpha.target_value)).toBe(5);
    const { rows: tr } = await db.query<any>(
      'SELECT name FROM personal_goal_translations WHERE personal_goal_id = ? AND locale = ?', [alpha.id, 'es']);
    expect(tr[0].name).toBe(`${NAME_A} ES`);
    const { rows: avail } = await db.query<any>(
      'SELECT status FROM gym_personal_goals WHERE gym_id = ? AND personal_goal_id = ?', [fresh, alpha.id]);
    expect(avail[0].status).toBe('active');

    const again = await request.post('/personal-goals/import').set(auth(fresh)).send({ base_personal_goal_ids: [baseA] });
    expect(again.body).toEqual({ imported: [], skipped: [baseA] });

    const list = await request.get('/personal-goals?limit=200').set(auth(fresh));
    expect(list.body.items.map((g: any) => g.id)).toEqual([alpha.id]);

  });

  it('requires auth and an admin', async () => {
    expect((await request.get('/personal-goals/base').set('x-gym-id', gymId)).status).toBe(401);
    const ro = await request.get('/personal-goals/base').set(auth(readOnlyGym));
    expect(ro.status).toBe(403);
    const roPost = await request.post('/personal-goals/import').set(auth(readOnlyGym))
      .send({ base_personal_goal_ids: [baseA] });
    expect(roPost.status).toBe(403);
  });

  it('lists live templates as not imported and filters by name', async () => {
    const res = await request.get('/personal-goals/base').set(auth(gymId));
    expect(res.status).toBe(200);
    const a = res.body.find((r: any) => r.id === baseA);
    expect(a).toMatchObject({ name: NAME_A, target_value: 5, target_unit: 'kg', imported: false, imported_personal_goal_id: null });
    const filtered = await request.get('/personal-goals/base?q=Import Test Goal Beta').set(auth(gymId));
    expect(filtered.body.map((r: any) => r.id)).toEqual([baseB]);
  });

  it('shows each template in the request locale and searches the localized text (#4379)', async () => {
    const es = await request.get('/personal-goals/base').set({ ...auth(gymId), 'x-locale': 'es' });
    expect(es.status).toBe(200);
    expect(es.body.find((r: any) => r.id === baseA)).toMatchObject({
      name: NAME_A, description: 'Template description',
      display_name: `${NAME_A} ES`, display_description: 'Descripción',
    });

    // A locale with no translation falls back to the base text.
    const ca = await request.get('/personal-goals/base').set({ ...auth(gymId), 'x-locale': 'ca' });
    expect(ca.body.find((r: any) => r.id === baseA)).toMatchObject({ display_name: NAME_A, display_description: 'Template description' });

    const search = await request.get(`/personal-goals/base?q=${encodeURIComponent('Beta ES')}`).set({ ...auth(gymId), 'x-locale': 'es' });
    expect(search.body.map((r: any) => r.id)).toEqual([baseB]);
  });

  it('imports the base data whatever locale the picker showed (#4379)', async () => {
    const fresh = await createTestGym('Import Goals Locale Gym');
    await createTestMembership(fresh, 'admin');
    const res = await request.post('/personal-goals/import').set({ ...auth(fresh), 'x-locale': 'es' }).send({ base_personal_goal_ids: [baseB] });
    expect(res.status).toBe(200);
    const { rows } = await db.query<any>('SELECT name, description FROM personal_goals WHERE gym_id = ?', [fresh]);
    expect(rows).toEqual([{ name: NAME_B, description: 'Template description' }]);
    const { rows: base } = await db.query<any>('SELECT name FROM base_personal_goals WHERE id = ?', [baseB]);
    expect(base[0].name).toBe(NAME_B);
  });

  it('validates the import body', async () => {
    for (const body of [{}, { base_personal_goal_ids: [] }, { base_personal_goal_ids: ['a'] }, { base_personal_goal_ids: [0] }]) {
      const res = await request.post('/personal-goals/import').set(auth(gymId)).send(body);
      expect(res.status).toBe(400);
    }
  });

  it('imports the selection as gym-owned goals once, and marks them', async () => {
    const res = await request.post('/personal-goals/import').set(auth(gymId)).send({ base_personal_goal_ids: [baseA] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ imported: [baseA], skipped: [] });

    const again = await request.post('/personal-goals/import').set(auth(gymId)).send({ base_personal_goal_ids: [baseA, baseB] });
    expect(again.body).toEqual({ imported: [baseB], skipped: [baseA] });

    const { rows } = await db.query<any>(
      'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id IN (?, ?)', [gymId, baseA, baseB]);
    expect(rows).toHaveLength(2);

    const list = await request.get('/personal-goals/base').set(auth(gymId));
    const a = list.body.find((r: any) => r.id === baseA);
    expect(a.imported).toBe(true);
    expect(a.imported_personal_goal_id).toBeTypeOf('number');

    const goals = await request.get('/personal-goals?limit=200').set(auth(gymId));
    const imported = goals.body.items.find((g: any) => g.name === NAME_A && g.gym_id === gymId);
    expect(imported).toMatchObject({ gym_id: gymId, is_system: true, base_personal_goal_id: baseA });
  });

  it('concurrent imports create it once', async () => {
    const gym = await createTestGym('Import Goals Concurrent Gym');
    await createTestMembership(gym, 'admin');
    await Promise.all([1, 2, 3].map(() =>
      request.post('/personal-goals/import').set(auth(gym)).send({ base_personal_goal_ids: [baseA] })));
    const { rows } = await db.query<any>(
      'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [gym, baseA]);
    expect(rows).toHaveLength(1);
  });

  it('keeps gym edits and deletions: a re-import neither overwrites nor resurrects', async () => {
    const { rows } = await db.query<any>(
      'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [gymId, baseA]);
    const goalId = rows[0].id;
    const put = await request.put(`/personal-goals/${goalId}`).set(auth(gymId)).send({ name: 'My renamed goal', description: 'mine' });
    expect(put.status).toBe(200);

    await request.post('/personal-goals/import').set(auth(gymId)).send({ base_personal_goal_ids: [baseA] });
    const { rows: after } = await db.query<any>('SELECT name, status FROM personal_goals WHERE id = ?', [goalId]);
    expect(after[0]).toMatchObject({ name: 'My renamed goal', status: 'active' });
    const { rows: prov } = await db.query<any>('SELECT base_personal_goal_id FROM personal_goals WHERE id = ?', [goalId]);
    expect(prov[0].base_personal_goal_id).toBe(baseA);
    const { rows: otherCopies } = await db.query<any>(
      'SELECT name FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [otherGym, baseA]);
    expect(otherCopies).toHaveLength(0);
    const { rows: base } = await db.query<any>('SELECT name FROM base_personal_goals WHERE id = ?', [baseA]);
    expect(base[0].name).toBe(NAME_A);

    expect((await request.delete(`/personal-goals/${goalId}`).set(auth(gymId))).status).toBe(204);
    const re = await request.post('/personal-goals/import').set(auth(gymId)).send({ base_personal_goal_ids: [baseA] });
    expect(re.body.imported).toEqual([]);
    const { rows: still } = await db.query<any>('SELECT status FROM personal_goals WHERE id = ?', [goalId]);
    expect(still[0].status).toBe('deleted');
  });

  it('is isolated between gyms', async () => {
    const { rows } = await db.query<any>(
      'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [otherGym, baseA]);
    expect(rows).toHaveLength(0);
    const list = await request.get('/personal-goals/base').set(auth(otherGym));
    expect(list.body.find((r: any) => r.id === baseA).imported).toBe(false);
  });

  it('ignores a template that does not exist or is deleted', async () => {
    const res = await request.post('/personal-goals/import').set(auth(otherGym)).send({ base_personal_goal_ids: [999999999] });
    expect(res.body).toEqual({ imported: [], skipped: [999999999] });
  });
});
