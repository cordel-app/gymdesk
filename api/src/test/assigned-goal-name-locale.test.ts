// #4380 — an Assigned Personal Goal's name is shown in the viewer's language:
// the staff router and the member's own report `goal_display_name`, the goal's
// stored translation for the request locale, the base name when the locale has
// none, and the assignment's own snapshot once the gym renamed the goal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { importBasePersonalGoals } from '../api/gym-default-personal-goals';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

const RUN = `${Date.now()}`;
let staffGymId: string;
let memberGymId: string;
let staffMemberId: number;
let ownMemberId: number;

function api(method: 'get' | 'post' | 'put', path: string, gym: string, locale?: string) {
  const req = (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return locale ? req.set('x-locale', locale) : req;
}

async function importWeightLoss(gym: string): Promise<number> {
  const { rows: [base] } = await db.query<{ id: number }>("SELECT id FROM base_personal_goals WHERE slug = 'weight_loss'");
  await importBasePersonalGoals(gym, [base.id], 'Test User');
  const { rows: [copy] } = await db.query<{ id: number }>(
    'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [gym, base.id],
  );
  return copy.id;
}

beforeAll(async () => {
  staffGymId = await createTestGym('Goal Name Locale Staff');
  await createTestMembership(staffGymId, 'admin');
  const { insertId } = await db.query(
    "INSERT INTO members (gym_id, name, email) VALUES (?, 'Locale Member', ?)", [staffGymId, `gnl-${RUN}@test.com`],
  );
  staffMemberId = insertId;

  memberGymId = await createTestGym('Goal Name Locale Member');
  await createTestMembership(memberGymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Own Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email)`,
    [memberGymId, `gnl-own-${RUN}@test.com`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
  ownMemberId = rows[0].id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('staff: /member-personal-goals', () => {
  it('reports an imported System goal in the request language, keeping the English snapshot', async () => {
    const goalId = await importWeightLoss(staffGymId);
    const created = await api('post', '/member-personal-goals', staffGymId, 'es')
      .send({ member_id: staffMemberId, personal_goal_id: goalId });
    expect(created.status).toBe(201);
    expect(created.body.goal_name).toBe('Weight Loss');
    expect(created.body.goal_display_name).toBe('Pérdida de peso');

    const ca = await api('get', `/member-personal-goals/${created.body.id}`, staffGymId, 'ca');
    expect(ca.body.goal_display_name).toBe('Pèrdua de pes');
    const en = await api('get', `/member-personal-goals?member_id=${staffMemberId}`, staffGymId, 'en');
    const row = en.body.items.find((r: any) => r.id === created.body.id);
    expect(row.goal_display_name).toBe('Weight Loss');
  });

  it('falls back to the base name for a locale with no translation', async () => {
    const goal = await api('post', '/personal-goals', staffGymId)
      .send({ name: `Swim ${RUN}`, translations: { es: { name: `Nadar ${RUN}` } } });
    expect(goal.status).toBe(201);
    const created = await api('post', '/member-personal-goals', staffGymId)
      .send({ member_id: staffMemberId, personal_goal_id: goal.body.id });
    const es = await api('get', `/member-personal-goals/${created.body.id}`, staffGymId, 'es');
    expect(es.body.goal_display_name).toBe(`Nadar ${RUN}`);
    const ca = await api('get', `/member-personal-goals/${created.body.id}`, staffGymId, 'ca');
    expect(ca.body.goal_display_name).toBe(`Swim ${RUN}`);
  });

  it('keeps the assigned name once the gym renamed the goal (#1034 snapshot)', async () => {
    const goal = await api('post', '/personal-goals', staffGymId)
      .send({ name: `Row ${RUN}`, translations: { es: { name: `Remar ${RUN}` } } });
    const created = await api('post', '/member-personal-goals', staffGymId)
      .send({ member_id: staffMemberId, personal_goal_id: goal.body.id });
    await api('put', `/personal-goals/${goal.body.id}`, staffGymId)
      .send({ name: `Rowing ${RUN}`, translations: { es: { name: `Remo ${RUN}` } } });
    const es = await api('get', `/member-personal-goals/${created.body.id}`, staffGymId, 'es');
    expect(es.body.goal_name).toBe(`Row ${RUN}`);
    expect(es.body.goal_display_name).toBe(`Row ${RUN}`);
  });
});

describe('member: /me/personal-goals', () => {
  it("reports the member's own goal in the request language", async () => {
    const goalId = await importWeightLoss(memberGymId);
    const created = await api('post', '/me/personal-goals', memberGymId, 'ca').send({ personal_goal_id: goalId });
    expect(created.status).toBe(201);
    expect(created.body.goal_display_name).toBe('Pèrdua de pes');
    const es = await api('get', '/me/personal-goals', memberGymId, 'es');
    const row = es.body.goals.find((g: any) => g.id === created.body.id);
    expect(row.goal_display_name).toBe('Pérdida de peso');
    expect(row.goal_name).toBe('Weight Loss');
    expect(ownMemberId).toBeGreaterThan(0);
  });
});
