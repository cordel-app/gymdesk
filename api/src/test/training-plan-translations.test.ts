// #4011 stage 3 — an Assigned Training Plan carries its name, description and
// Member Notes in every language. Assigning a Training Plan Template copies the
// template's three texts and every translation onto the plan (a field the
// assignment overrides keeps no template translation); the plan reads report
// `display_*` for `x-locale` beside the stored maps; `PUT` takes the three maps
// and `member_notes` (omitted keeps, `{}` clears); a Duplicate and a version
// Draft carry them, and a metadata-only version writes them back onto the plan.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let tptId: number;

function call(method: 'get' | 'post' | 'put', path: string, locale?: string, g = gymId) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);
  return locale ? req.set('x-locale', locale) : req;
}

async function readPlan(planId: number, locale?: string) {
  const res = await call('get', `/members/${memberId}/training-plans/${planId}`, locale);
  expect(res.status).toBe(200);
  return res.body;
}

beforeAll(async () => {
  gymId = await createTestGym('TP Translations Gym');
  otherGymId = await createTestGym('TP Translations Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
  const { insertId: mId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Plan Translations Member', `tp-tr-${Date.now()}@test.com`],
  );
  memberId = mId;

  const { insertId: tId } = await db.query(
    "INSERT INTO training_plan_templates (gym_id, name, description, member_notes, status) VALUES (?, 'Strength', 'Three days', 'Warm up first', 'active')",
    [gymId],
  );
  tptId = tId;
  await db.query(
    "INSERT INTO training_plan_template_translations (training_plan_template_id, locale, name) VALUES (?, 'es', 'Fuerza')",
    [tptId],
  );
  await db.query(
    "INSERT INTO training_plan_template_description_translations (training_plan_template_id, locale, description) VALUES (?, 'es', 'Tres días')",
    [tptId],
  );
  await db.query(
    "INSERT INTO training_plan_template_member_notes_translations (training_plan_template_id, locale, member_notes) VALUES (?, 'es', 'Calienta primero')",
    [tptId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Assigned Training Plan texts in every language (#4011 stage 3)', () => {
  let planId: number;

  it('assigning a template copies its name, description and Member Notes with every translation', async () => {
    const res = await call('post', `/members/${memberId}/member-training-plans`).send({ template_id: tptId });
    expect(res.status).toBe(201);
    planId = res.body.training_plan_id;

    const es = await readPlan(planId, 'es');
    expect(es.name).toBe('Strength');
    expect(es.member_notes).toBe('Warm up first');
    expect(es.display_name).toBe('Fuerza');
    expect(es.display_description).toBe('Tres días');
    expect(es.display_member_notes).toBe('Calienta primero');
    expect(es.translations).toEqual({ es: 'Fuerza' });
    expect(es.description_translations).toEqual({ es: { description: 'Tres días' } });
    expect(es.member_notes_translations).toEqual({ es: { member_notes: 'Calienta primero' } });

    // A locale with no translation falls back to the base values.
    const ca = await readPlan(planId, 'ca');
    expect(ca.display_name).toBe('Strength');
    expect(ca.display_description).toBe('Three days');
    expect(ca.display_member_notes).toBe('Warm up first');
  });

  it('the plan keeps its own copy: editing the template moves nothing', async () => {
    await db.query(
      "UPDATE training_plan_template_translations SET name = 'Fuerza 2' WHERE training_plan_template_id = ? AND locale = 'es'",
      [tptId],
    );
    expect((await readPlan(planId, 'es')).display_name).toBe('Fuerza');
    await db.query(
      "UPDATE training_plan_template_translations SET name = 'Fuerza' WHERE training_plan_template_id = ? AND locale = 'es'",
      [tptId],
    );
  });

  it('PUT writes the maps and member_notes; an omitted map keeps, `{}` clears, a bad one is a 400', async () => {
    const put = await call('put', `/members/${memberId}/training-plans/${planId}`, 'es').send({
      member_notes: 'Hydrate',
      translations: { es: 'Fuerza total', ca: 'Força' },
      member_notes_translations: { es: { member_notes: 'Hidrátate' } },
    });
    expect(put.status).toBe(200);
    expect(put.body.member_notes).toBe('Hydrate');
    expect(put.body.display_name).toBe('Fuerza total');
    expect(put.body.display_member_notes).toBe('Hidrátate');
    // Not mentioned: kept.
    expect(put.body.description_translations).toEqual({ es: { description: 'Tres días' } });

    const cleared = await call('put', `/members/${memberId}/training-plans/${planId}`)
      .send({ description_translations: {} });
    expect(cleared.status).toBe(200);
    expect(cleared.body.description_translations).toEqual({});
    expect(cleared.body.translations).toEqual({ es: 'Fuerza total', ca: 'Força' });

    const bad = await call('put', `/members/${memberId}/training-plans/${planId}`)
      .send({ translations: { xx: 'Nope' } });
    expect(bad.status).toBe(400);
    const badNotes = await call('put', `/members/${memberId}/training-plans/${planId}`).send({ member_notes: 5 });
    expect(badNotes.status).toBe(400);
  });

  it('a Duplicate carries every language of the three texts', async () => {
    const res = await call('post', `/members/${memberId}/training-plans/${planId}/duplicate`, 'es');
    expect(res.status).toBe(201);
    expect(res.body.member_notes).toBe('Hydrate');
    expect(res.body.translations).toEqual({ es: 'Fuerza total', ca: 'Força' });
    expect(res.body.member_notes_translations).toEqual({ es: { member_notes: 'Hidrátate' } });
  });

  it('a version Draft carries them, and a metadata-only Activate writes them back onto the plan', async () => {
    // Make the plan's start before today so Edit opens a version Draft (#3409).
    await db.query("UPDATE training_plans SET start_date = DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY) WHERE id = ?", [planId]);
    const draft = await call('post', `/members/${memberId}/training-plans/${planId}/edit-draft`, 'es');
    expect([200, 201]).toContain(draft.status);
    const draftId = draft.body.id;
    expect(draftId).not.toBe(planId);
    expect(draft.body.member_notes_translations).toEqual({ es: { member_notes: 'Hidrátate' } });

    const edited = await call('put', `/members/${memberId}/training-plans/${draftId}`)
      .send({ member_notes: 'Rest well', member_notes_translations: { es: { member_notes: 'Descansa bien' } } });
    expect(edited.status).toBe(200);

    const act = await call('post', `/members/${memberId}/training-plans/${draftId}/activate`, 'es');
    expect(act.status).toBe(200);
    expect(act.body.updated_in_place).toBe(true);
    expect(act.body.id).toBe(planId);
    expect(act.body.member_notes).toBe('Rest well');
    expect(act.body.display_member_notes).toBe('Descansa bien');
    expect(act.body.translations).toEqual({ es: 'Fuerza total', ca: 'Força' });
  });

  it('the gym-wide list reports the maps, and another gym cannot read or write the plan', async () => {
    const list = await call('get', `/training-plans?member_id=${memberId}`, 'es');
    expect(list.status).toBe(200);
    const row = list.body.items.find((r: any) => r.id === planId);
    expect(row.display_name).toBe('Fuerza total');
    expect(row.member_notes_translations).toEqual({ es: { member_notes: 'Descansa bien' } });

    const other = await call('get', `/members/${memberId}/training-plans/${planId}`, undefined, otherGymId);
    expect(other.status).toBe(404);
    const otherPut = await call('put', `/members/${memberId}/training-plans/${planId}`, undefined, otherGymId)
      .send({ translations: { es: 'Hack' } });
    expect(otherPut.status).toBe(404);
    expect((await readPlan(planId, 'es')).display_name).toBe('Fuerza total');
  });

  it('an assignment that names its own plan carries no template name translation', async () => {
    const res = await call('post', `/members/${memberId}/member-training-plans`)
      .send({ template_id: tptId, name: 'My own plan', confirm: true });
    expect(res.status).toBe(201);
    const es = await readPlan(res.body.training_plan_id, 'es');
    expect(es.display_name).toBe('My own plan');
    expect(es.translations).toEqual({});
    // The fields it did not override keep the template's languages.
    expect(es.display_description).toBe('Tres días');
    expect(es.display_member_notes).toBe('Calienta primero');
  });

  it('GET /training-plans/locales answers the languages the globe offers', async () => {
    const res = await call('get', '/training-plans/locales');
    expect(res.status).toBe(200);
    expect(res.body.base_locale).toBeTruthy();
    expect(Array.isArray(res.body.translatable)).toBe(true);
  });

  it('unauthenticated requests are refused', async () => {
    const res = await request.get(`/members/${memberId}/training-plans/${planId}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});
