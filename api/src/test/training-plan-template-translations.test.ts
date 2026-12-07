// #4011 stage 1 — multilingual Training Plan Template names and descriptions,
// following Workout Templates (#3604): `training_plan_templates.name` /
// `.description` are the base value and fallback, migration 544's two
// junctions hold one row per locale, and every read reports `display_name` /
// `display_description` for the caller's `x-locale` beside the stored maps.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const PREFIX = 'Zz4011 ';
const baseIds: number[] = [];
let gymId: string;
let otherGymId: string;

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockUser(user: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(user as any);
}

beforeEach(() => { mockUser(regularUser); });

function gym(method: 'get' | 'post' | 'put', path: string, locale?: string, g = gymId) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);
  return locale ? req.set('x-locale', locale) : req;
}

async function createBaseTemplate(
  name: string, description: string | null,
  names: Record<string, string>, descriptions: Record<string, string>,
): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO training_plan_templates (gym_id, name, description, status) VALUES (NULL, ?, ?, 'active')",
    [name, description],
  );
  baseIds.push(insertId);
  for (const [locale, value] of Object.entries(names)) {
    await db.query(
      'INSERT INTO training_plan_template_translations (training_plan_template_id, locale, name) VALUES (?, ?, ?)',
      [insertId, locale, value],
    );
  }
  for (const [locale, value] of Object.entries(descriptions)) {
    await db.query(
      'INSERT INTO training_plan_template_description_translations (training_plan_template_id, locale, description) VALUES (?, ?, ?)',
      [insertId, locale, value],
    );
  }
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('TPT Translations Gym');
  otherGymId = await createTestGym('TPT Translations Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  if (baseIds.length) {
    await db.query(`DELETE FROM training_plan_templates WHERE id IN (${baseIds.map(() => '?').join(',')})`, baseIds);
  }
  await db.end();
});

describe('gym Training Plan Templates', () => {
  it('stores both maps on create and resolves them per locale, falling back to the base text', async () => {
    const res = await gym('post', '/training-plan-templates')
      .send({
        name: `${PREFIX}Strength`,
        description: 'Three days a week',
        translations: { es: `${PREFIX}Fuerza` },
        description_translations: { es: { description: 'Tres días a la semana' } },
      })
      .expect(201);
    expect(res.body.translations).toEqual({ es: `${PREFIX}Fuerza` });
    expect(res.body.description_translations).toEqual({ es: { description: 'Tres días a la semana' } });

    const es = await gym('get', `/training-plan-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_name).toBe(`${PREFIX}Fuerza`);
    expect(es.body.display_description).toBe('Tres días a la semana');
    expect(es.body.name).toBe(`${PREFIX}Strength`);

    const ca = await gym('get', `/training-plan-templates/${res.body.id}`, 'ca').expect(200);
    expect(ca.body.display_name).toBe(`${PREFIX}Strength`);
    expect(ca.body.display_description).toBe('Three days a week');
  });

  it('PUT that omits the maps keeps them; {} clears them; an unknown locale is a 400', async () => {
    const created = await gym('post', '/training-plan-templates')
      .send({ name: `${PREFIX}Hypertrophy`, translations: { es: `${PREFIX}Hipertrofia`, ca: `${PREFIX}Hipertròfia` } })
      .expect(201);
    const id = created.body.id;

    const kept = await gym('put', `/training-plan-templates/${id}`).send({ status: 'inactive' }).expect(200);
    expect(kept.body.translations).toEqual({ es: `${PREFIX}Hipertrofia`, ca: `${PREFIX}Hipertròfia` });

    await gym('put', `/training-plan-templates/${id}`).send({ translations: { fr: 'Hypertrophie' } }).expect(400);
    await gym('put', `/training-plan-templates/${id}`).send({ description_translations: { fr: { description: 'x' } } }).expect(400);

    const cleared = await gym('put', `/training-plan-templates/${id}`).send({ translations: {} }).expect(200);
    expect(cleared.body.translations).toEqual({});
  });

  it('the list carries display_name and the name filter matches a translation', async () => {
    await gym('post', '/training-plan-templates')
      .send({ name: `${PREFIX}Mobility`, translations: { es: `${PREFIX}Movilidad` } })
      .expect(201);
    const res = await gym('get', `/training-plan-templates?limit=50&name=${encodeURIComponent('Movilidad')}`, 'es').expect(200);
    const row = res.body.items.find((r: any) => r.name === `${PREFIX}Mobility`);
    expect(row.display_name).toBe(`${PREFIX}Movilidad`);
  });

  it('Duplicate copies both maps', async () => {
    const created = await gym('post', '/training-plan-templates')
      .send({
        name: `${PREFIX}Endurance`, description: 'Long runs',
        translations: { es: `${PREFIX}Resistencia` },
        description_translations: { ca: { description: 'Curses llargues' } },
      })
      .expect(201);
    const dup = await gym('post', `/training-plan-templates/${created.body.id}/duplicate`).expect(201);
    expect(dup.body.translations).toEqual({ es: `${PREFIX}Resistencia` });
    expect(dup.body.description_translations).toEqual({ ca: { description: 'Curses llargues' } });
  });

  it('importing a System template copies every translation, and the copy keeps them independently', async () => {
    const baseId = await createBaseTemplate(
      `${PREFIX}System Beginner`, 'For beginners',
      { es: `${PREFIX}Principiante`, ca: `${PREFIX}Principiant` },
      { es: 'Para principiantes', ca: 'Per a principiants' },
    );
    const imported = await gym('post', '/training-plan-templates/import').send({ baseTemplateIds: [baseId] }).expect(201);
    const copyId = imported.body.imported[0];

    const copy = await gym('get', `/training-plan-templates/${copyId}`, 'ca').expect(200);
    expect(copy.body.translations).toEqual({ es: `${PREFIX}Principiante`, ca: `${PREFIX}Principiant` });
    expect(copy.body.display_description).toBe('Per a principiants');

    // Editing the System template's translations leaves the gym's copy alone.
    await db.query('DELETE FROM training_plan_template_translations WHERE training_plan_template_id = ?', [baseId]);
    const after = await gym('get', `/training-plan-templates/${copyId}`, 'es').expect(200);
    expect(after.body.display_name).toBe(`${PREFIX}Principiante`);

    await gym('get', `/training-plan-templates/${copyId}`, 'es', otherGymId).expect(404);
  });

  it('the languages endpoint answers the configured locales, and 401 without a token', async () => {
    const res = await gym('get', '/training-plan-templates/locales').expect(200);
    expect(res.body.base_locale).toBe('en');
    expect(res.body.translatable).toEqual(expect.arrayContaining(['es', 'ca']));
    await request.get('/training-plan-templates/locales').set('x-gym-id', gymId).expect(401);
  });
});

// #4011 stage 2 — the Member Notes (migration 545): the base column plus a
// junction per locale, judged by #3474's rule and copied with the template.
describe('Training Plan Template member notes', () => {
  it('stores the notes and their translations, resolving them per locale with the base text as fallback', async () => {
    const res = await gym('post', '/training-plan-templates')
      .send({
        name: `${PREFIX}Notes Strength`,
        member_notes: '  Warm up first  ',
        member_notes_translations: { es: { member_notes: 'Calienta primero' } },
      })
      .expect(201);
    expect(res.body.member_notes).toBe('Warm up first');
    expect(res.body.member_notes_translations).toEqual({ es: { member_notes: 'Calienta primero' } });

    const es = await gym('get', `/training-plan-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_member_notes).toBe('Calienta primero');
    const ca = await gym('get', `/training-plan-templates/${res.body.id}`, 'ca').expect(200);
    expect(ca.body.display_member_notes).toBe('Warm up first');
  });

  it('omitting the fields keeps them, null and {} clear them, and invalid values are a 400', async () => {
    const created = await gym('post', '/training-plan-templates')
      .send({
        name: `${PREFIX}Notes Keep`,
        member_notes: 'Hydrate',
        member_notes_translations: { ca: { member_notes: 'Hidrata\'t' } },
      })
      .expect(201);
    const id = created.body.id;

    const kept = await gym('put', `/training-plan-templates/${id}`).send({ status: 'inactive' }).expect(200);
    expect(kept.body.member_notes).toBe('Hydrate');
    expect(kept.body.member_notes_translations).toEqual({ ca: { member_notes: "Hidrata't" } });

    await gym('put', `/training-plan-templates/${id}`).send({ member_notes: 42 }).expect(400);
    await gym('put', `/training-plan-templates/${id}`).send({ member_notes_translations: { fr: { member_notes: 'x' } } }).expect(400);
    await gym('put', `/training-plan-templates/${id}`).send({ member_notes_translations: { en: { member_notes: 'x' } } }).expect(400);

    const cleared = await gym('put', `/training-plan-templates/${id}`)
      .send({ member_notes: null, member_notes_translations: {} })
      .expect(200);
    expect(cleared.body.member_notes).toBeNull();
    expect(cleared.body.member_notes_translations).toEqual({});
  });

  it('Duplicate copies the notes in every language', async () => {
    const created = await gym('post', '/training-plan-templates')
      .send({
        name: `${PREFIX}Notes Dup`, member_notes: 'Rest on Sundays',
        member_notes_translations: { es: { member_notes: 'Descansa el domingo' } },
      })
      .expect(201);
    const dup = await gym('post', `/training-plan-templates/${created.body.id}/duplicate`).expect(201);
    expect(dup.body.member_notes).toBe('Rest on Sundays');
    expect(dup.body.member_notes_translations).toEqual({ es: { member_notes: 'Descansa el domingo' } });
  });

  it('importing a System template copies the notes and every translation; a resync leaves the copy\'s notes alone', async () => {
    const baseId = await createBaseTemplate(`${PREFIX}System Notes`, 'Base', {}, {});
    await db.query('UPDATE training_plan_templates SET member_notes = ? WHERE id = ?', ['Sleep 8 hours', baseId]);
    await db.query(
      'INSERT INTO training_plan_template_member_notes_translations (training_plan_template_id, locale, member_notes) VALUES (?, ?, ?), (?, ?, ?)',
      [baseId, 'es', 'Duerme 8 horas', baseId, 'ca', 'Dorm 8 hores'],
    );
    const imported = await gym('post', '/training-plan-templates/import').send({ baseTemplateIds: [baseId] }).expect(201);
    const copyId = imported.body.imported[0];

    const copy = await gym('get', `/training-plan-templates/${copyId}`, 'ca').expect(200);
    expect(copy.body.member_notes).toBe('Sleep 8 hours');
    expect(copy.body.display_member_notes).toBe('Dorm 8 hores');
    expect(copy.body.member_notes_translations).toEqual({
      es: { member_notes: 'Duerme 8 horas' }, ca: { member_notes: 'Dorm 8 hores' },
    });

    // The gym edits its notes; a resync of a changed System name keeps them.
    await gym('put', `/training-plan-templates/${copyId}`)
      .send({ member_notes: 'Gym notes', member_notes_translations: { es: { member_notes: 'Notas del gimnasio' } } })
      .expect(200);
    await db.query('UPDATE training_plan_templates SET name = ? WHERE id = ?', [`${PREFIX}System Notes v2`, baseId]);
    await gym('post', `/training-plan-templates/${copyId}/resync-with-system`).expect(200);
    const after = await gym('get', `/training-plan-templates/${copyId}`, 'es').expect(200);
    expect(after.body.name).toBe(`${PREFIX}System Notes v2`);
    expect(after.body.member_notes).toBe('Gym notes');
    expect(after.body.display_member_notes).toBe('Notas del gimnasio');
  });

  it('superadmin writes a Base template\'s notes in every language', async () => {
    mockUser(superadminUser);
    const created = await gym('post', '/platform/training-plan-templates')
      .send({ name: `${PREFIX}Base Notes`, member_notes: 'Stretch daily', member_notes_translations: { es: { member_notes: 'Estira cada día' } } })
      .expect(201);
    baseIds.push(created.body.id);
    expect(created.body.member_notes).toBe('Stretch daily');

    const updated = await gym('put', `/platform/training-plan-templates/${created.body.id}`, 'es')
      .send({ member_notes_translations: { ca: { member_notes: 'Estira cada dia' } } })
      .expect(200);
    expect(updated.body.member_notes_translations).toEqual({ ca: { member_notes: 'Estira cada dia' } });
    expect(updated.body.display_member_notes).toBe('Stretch daily');
  });
});

describe('Base Training Plan Templates (platform)', () => {
  it('superadmin writes both maps; the gym-facing /base read reports them', async () => {
    mockUser(superadminUser);
    const created = await gym('post', '/platform/training-plan-templates')
      .send({ name: `${PREFIX}Base Power`, translations: { es: `${PREFIX}Potencia` } })
      .expect(201);
    baseIds.push(created.body.id);
    expect(created.body.translations).toEqual({ es: `${PREFIX}Potencia` });

    const updated = await gym('put', `/platform/training-plan-templates/${created.body.id}`, 'ca')
      .send({ translations: { es: `${PREFIX}Potencia`, ca: `${PREFIX}Potència` }, description_translations: { ca: { description: 'Força' } } })
      .expect(200);
    expect(updated.body.display_name).toBe(`${PREFIX}Potència`);
    expect(updated.body.display_description).toBe('Força');

    mockUser(regularUser);
    const base = await gym('get', '/training-plan-templates/base', 'es').expect(200);
    const row = base.body.find((r: any) => r.id === created.body.id);
    expect(row.display_name).toBe(`${PREFIX}Potencia`);
  });

  it('a non-superadmin cannot write a Base Training Plan Template', async () => {
    await gym('post', '/platform/training-plan-templates').send({ name: `${PREFIX}Nope` }).expect(403);
  });
});
