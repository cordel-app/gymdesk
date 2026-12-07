// #4014 stage 3 — the Members App reads an Assigned Nutrition Plan's name,
// description and Member Notes in the member's language: `GET /me/nutrition-plan`
// reports them under the fields' own names, resolved member's language →
// English (the plan's own column) → the first stored translation, and drops the
// edit-only translation maps (#4011 stage 4's rule for Training Plans).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;

const asMember = (locale: string) =>
  request.get('/me/nutrition-plan').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).set('x-locale', locale);

beforeAll(async () => {
  gymId = await createTestGym('Me Nutrition Plan Texts Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Texts Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email)`,
    [gymId, `me-np-texts-${Date.now()}@test.com`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
  const memberId = rows[0].id;

  // English (base) has a name only: no description, no Member Notes.
  const { insertId: planId } = await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, description, member_notes, status, start_date)
     VALUES (?, ?, 'Balanced', NULL, NULL, 'active', CURRENT_DATE)`,
    [gymId, memberId],
  );
  await db.query("INSERT INTO member_nutrition_plan_translations (member_nutrition_plan_id, locale, name) VALUES (?, 'es', 'Equilibrado')", [planId]);
  await db.query(
    "INSERT INTO member_nutrition_plan_description_translations (member_nutrition_plan_id, locale, description) VALUES (?, 'ca', 'Cinc àpats')",
    [planId],
  );
  await db.query(
    "INSERT INTO member_nutrition_plan_member_notes_translations (member_nutrition_plan_id, locale, member_notes) VALUES (?, 'es', 'Bebe agua')",
    [planId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Members App Nutrition Plan texts (#4014 stage 3)', () => {
  it("reports the member's language where a translation exists, and drops the maps", async () => {
    const res = await asMember('es');
    expect(res.status).toBe(200);
    const { plan } = res.body;
    expect(plan.name).toBe('Equilibrado');
    expect(plan.member_notes).toBe('Bebe agua');
    // No Spanish or English description: the first stored translation.
    expect(plan.description).toBe('Cinc àpats');
    for (const field of ['translations', 'description_translations', 'member_notes_translations', 'display_name', 'display_description', 'display_member_notes']) {
      expect(plan).not.toHaveProperty(field);
    }
  });

  it('falls back to English, then to the first stored translation', async () => {
    const res = await asMember('en');
    expect(res.status).toBe(200);
    const { plan } = res.body;
    expect(plan.name).toBe('Balanced');
    expect(plan.description).toBe('Cinc àpats');
    expect(plan.member_notes).toBe('Bebe agua');
  });

  it('a language with its own description reads it, and English for the name', async () => {
    const res = await asMember('ca');
    expect(res.status).toBe(200);
    const { plan } = res.body;
    expect(plan.name).toBe('Balanced');
    expect(plan.description).toBe('Cinc àpats');
    expect(plan.member_notes).toBe('Bebe agua');
  });
});
