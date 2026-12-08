// #4014 stage 2 — an Assigned Nutrition Plan carries its name, description and
// Member Notes in every language. Assigning a Nutrition Plan Template copies the
// template's translations onto the plan (a field the assignment overrides keeps
// no template translation); the plan reads report `display_*` for `x-locale`
// beside the stored maps; `PUT` takes the three maps (omitted keeps, `{}`
// clears); a Duplicate and a version Draft carry them, a metadata-only
// activation writes them back onto the plan, and Convert to Template copies them.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { gymToday } from '../domain/workoutProgress';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let templateId: number;

function call(method: 'get' | 'post' | 'put', path: string, locale?: string, g = gymId) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);
  return locale ? req.set('x-locale', locale) : req;
}

async function readPlan(planId: number, locale?: string) {
  const res = await call('get', `/member-nutrition-plans/${planId}`, locale);
  expect(res.status).toBe(200);
  return res.body;
}

// The plan's edit mode is judged against the gym's own date (#3405), so a plan that
// starts "today" must start on the gym's today, not the UTC one: between midnight in the
// gym's zone and midnight UTC the two differ and the plan read as versioned (409).
let gymTimeZone = 'Europe/Madrid';
const today = () => gymToday(new Date(), gymTimeZone);

beforeAll(async () => {
  gymId = await createTestGym('MNP Translations Gym');
  otherGymId = await createTestGym('MNP Translations Other Gym');
  const { rows: tz } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  gymTimeZone = (tz as any[])[0]?.time_zone ?? gymTimeZone;
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
  const { insertId: mId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Nutrition Translations Member', `mnp-tr-${Date.now()}@test.com`],
  );
  memberId = mId;

  const { insertId: tId } = await db.query(
    "INSERT INTO nutrition_plan_templates (gym_id, name, description, member_notes, status) VALUES (?, 'Balanced', 'Five meals', 'Drink water', 'active')",
    [gymId],
  );
  templateId = tId;
  await db.query(
    "INSERT INTO nutrition_plan_template_translations (nutrition_plan_template_id, locale, name) VALUES (?, 'es', 'Equilibrado')",
    [templateId],
  );
  await db.query(
    "INSERT INTO nutrition_plan_template_description_translations (nutrition_plan_template_id, locale, description) VALUES (?, 'es', 'Cinco comidas')",
    [templateId],
  );
  await db.query(
    "INSERT INTO nutrition_plan_template_member_notes_translations (nutrition_plan_template_id, locale, member_notes) VALUES (?, 'es', 'Bebe agua')",
    [templateId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Assigned Nutrition Plan texts in every language (#4014 stage 2)', () => {
  let planId: number;

  it('assigning a template copies every translation of its name, description and Member Notes', async () => {
    const res = await call('post', '/member-nutrition-plans', 'es')
      .send({ member_id: memberId, template_id: templateId, start_date: today() });
    expect(res.status).toBe(201);
    planId = res.body.id;
    expect(res.body.display_name).toBe('Equilibrado');

    const es = await readPlan(planId, 'es');
    expect(es.name).toBe('Balanced');
    expect(es.member_notes).toBe('Drink water');
    expect(es.display_name).toBe('Equilibrado');
    expect(es.display_description).toBe('Cinco comidas');
    expect(es.display_member_notes).toBe('Bebe agua');
    expect(es.translations).toEqual({ es: 'Equilibrado' });
    expect(es.description_translations).toEqual({ es: { description: 'Cinco comidas' } });
    expect(es.member_notes_translations).toEqual({ es: { member_notes: 'Bebe agua' } });

    // A locale with no translation falls back to the base values.
    const ca = await readPlan(planId, 'ca');
    expect(ca.display_name).toBe('Balanced');
    expect(ca.display_description).toBe('Five meals');
    expect(ca.display_member_notes).toBe('Drink water');
  });

  it('the plan keeps its own copy: editing the template moves nothing', async () => {
    await db.query(
      "UPDATE nutrition_plan_template_translations SET name = 'Equilibrado 2' WHERE nutrition_plan_template_id = ? AND locale = 'es'",
      [templateId],
    );
    expect((await readPlan(planId, 'es')).display_name).toBe('Equilibrado');
    await db.query(
      "UPDATE nutrition_plan_template_translations SET name = 'Equilibrado' WHERE nutrition_plan_template_id = ? AND locale = 'es'",
      [templateId],
    );
  });

  it('PUT writes the maps; an omitted map keeps, `{}` clears, a bad one is a 400', async () => {
    const put = await call('put', `/member-nutrition-plans/${planId}`, 'es').send({
      member_notes: 'Hydrate',
      translations: { es: 'Plan equilibrado', ca: 'Equilibrat' },
      member_notes_translations: { es: { member_notes: 'Hidrátate' } },
    });
    expect(put.status).toBe(200);
    expect(put.body.member_notes).toBe('Hydrate');
    expect(put.body.display_name).toBe('Plan equilibrado');
    expect(put.body.display_member_notes).toBe('Hidrátate');
    expect(put.body.description_translations).toEqual({ es: { description: 'Cinco comidas' } });

    const cleared = await call('put', `/member-nutrition-plans/${planId}`).send({ description_translations: {} });
    expect(cleared.status).toBe(200);
    expect(cleared.body.description_translations).toEqual({});
    expect(cleared.body.translations).toEqual({ es: 'Plan equilibrado', ca: 'Equilibrat' });

    const bad = await call('put', `/member-nutrition-plans/${planId}`).send({ translations: { xx: 'Nope' } });
    expect(bad.status).toBe(400);
  });

  it('the list reports the localized name and the maps', async () => {
    const list = await call('get', `/member-nutrition-plans?member_id=${memberId}`, 'es');
    expect(list.status).toBe(200);
    const row = list.body.find((r: any) => r.id === planId);
    expect(row.display_name).toBe('Plan equilibrado');
    expect(row.member_notes_translations).toEqual({ es: { member_notes: 'Hidrátate' } });
  });

  it('a Duplicate carries every language of the three texts', async () => {
    const res = await call('post', `/member-nutrition-plans/${planId}/duplicate`, 'es');
    expect(res.status).toBe(201);
    expect(res.body.translations).toEqual({ es: 'Plan equilibrado', ca: 'Equilibrat' });
    expect(res.body.member_notes_translations).toEqual({ es: { member_notes: 'Hidrátate' } });
    // Leave the member one active plan (Duplicate creates an active copy).
    await db.query("UPDATE member_nutrition_plans SET status = 'completed' WHERE id = ?", [res.body.id]);
  });

  it('a version Draft carries them, and a metadata-only Activate writes them back onto the plan', async () => {
    await db.query(
      'UPDATE member_nutrition_plans SET start_date = DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY) WHERE id = ?',
      [planId],
    );
    const draft = await call('post', `/member-nutrition-plans/${planId}/edit-draft`, 'es');
    expect([200, 201]).toContain(draft.status);
    const draftId = draft.body.id;
    expect(draftId).not.toBe(planId);
    expect(draft.body.member_notes_translations).toEqual({ es: { member_notes: 'Hidrátate' } });

    const edited = await call('put', `/member-nutrition-plans/${draftId}`)
      .send({ member_notes: 'Rest well', member_notes_translations: { es: { member_notes: 'Descansa bien' } } });
    expect(edited.status).toBe(200);

    const act = await call('post', `/member-nutrition-plans/${draftId}/activate`, 'es');
    expect(act.status).toBe(200);
    expect(act.body.updated_in_place).toBe(true);
    expect(act.body.id).toBe(planId);
    expect(act.body.member_notes).toBe('Rest well');
    expect(act.body.display_member_notes).toBe('Descansa bien');
    expect(act.body.translations).toEqual({ es: 'Plan equilibrado', ca: 'Equilibrat' });
  });

  it('Convert to Template copies the plan texts in every language', async () => {
    const res = await call('post', `/member-nutrition-plans/${planId}/convert-to-template`);
    expect(res.status).toBe(201);
    const tpl = await call('get', `/nutrition-plan-templates/${res.body.id}`, 'es');
    expect(tpl.status).toBe(200);
    expect(tpl.body.display_member_notes).toBe('Descansa bien');
    // The template 'Balanced' exists, so the copy is suffixed and takes none of the plan's name translations.
    expect(res.body.name).toBe('Balanced (Copy)');
    expect(tpl.body.translations).toEqual({});
  });

  it('an assignment that names its own plan carries no template name translation', async () => {
    const res = await call('post', '/member-nutrition-plans')
      .send({ member_id: memberId, template_id: templateId, name: 'My own plan', start_date: today(), confirm: true });
    expect(res.status).toBe(201);
    const es = await readPlan(res.body.id, 'es');
    expect(es.display_name).toBe('My own plan');
    expect(es.translations).toEqual({});
    expect(es.display_description).toBe('Cinco comidas');
    expect(es.display_member_notes).toBe('Bebe agua');
  });

  it('another gym cannot read or write the plan', async () => {
    const other = await call('get', `/member-nutrition-plans/${planId}`, undefined, otherGymId);
    expect(other.status).toBe(404);
    const otherPut = await call('put', `/member-nutrition-plans/${planId}`, undefined, otherGymId)
      .send({ translations: { es: 'Hack' } });
    expect(otherPut.status).toBe(404);
    expect((await readPlan(planId, 'es')).display_name).toBe('Plan equilibrado');
  });

  it('GET /member-nutrition-plans/locales answers the languages the globe offers', async () => {
    const res = await call('get', '/member-nutrition-plans/locales');
    expect(res.status).toBe(200);
    expect(res.body.base_locale).toBeTruthy();
    expect(Array.isArray(res.body.translatable)).toBe(true);
  });

  it('unauthenticated requests are refused', async () => {
    const res = await request.get(`/member-nutrition-plans/${planId}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});
