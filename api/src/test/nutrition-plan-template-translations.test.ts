// #4014 stage 1 — multilingual Nutrition Plan Template names, descriptions and
// member notes, following Training Plan Templates (#4011):
// `nutrition_plan_templates.name` / `.description` / `.member_notes` are the base
// value and fallback, migration 547's three junctions hold one row per locale,
// and every read reports `display_name` / `display_description` /
// `display_member_notes` for the caller's `x-locale` beside the stored maps.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const PREFIX = 'Zz4014 ';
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

async function createBaseTemplate(name: string, description: string | null, memberNotes: string | null): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO nutrition_plan_templates (gym_id, name, description, member_notes, status) VALUES (NULL, ?, ?, ?, 'active')",
    [name, description, memberNotes],
  );
  baseIds.push(insertId);
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('NPT Translations Gym');
  otherGymId = await createTestGym('NPT Translations Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  if (baseIds.length) {
    await db.query(`DELETE FROM nutrition_plan_templates WHERE id IN (${baseIds.map(() => '?').join(',')})`, baseIds);
  }
  await db.end();
});

describe('gym Nutrition Plan Templates', () => {
  it('stores all three maps on create and resolves them per locale, falling back to the base text', async () => {
    const res = await gym('post', '/nutrition-plan-templates')
      .send({
        name: `${PREFIX}Keto`,
        description: 'Low carb',
        member_notes: 'Drink water',
        translations: { es: `${PREFIX}Cetogénica` },
        description_translations: { es: { description: 'Bajo en carbohidratos' } },
        member_notes_translations: { es: { member_notes: 'Bebe agua' } },
      })
      .expect(201);
    expect(res.body.translations).toEqual({ es: `${PREFIX}Cetogénica` });
    expect(res.body.description_translations).toEqual({ es: { description: 'Bajo en carbohidratos' } });
    expect(res.body.member_notes_translations).toEqual({ es: { member_notes: 'Bebe agua' } });

    const es = await gym('get', `/nutrition-plan-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_name).toBe(`${PREFIX}Cetogénica`);
    expect(es.body.display_description).toBe('Bajo en carbohidratos');
    expect(es.body.display_member_notes).toBe('Bebe agua');
    expect(es.body.name).toBe(`${PREFIX}Keto`);

    const ca = await gym('get', `/nutrition-plan-templates/${res.body.id}`, 'ca').expect(200);
    expect(ca.body.display_name).toBe(`${PREFIX}Keto`);
    expect(ca.body.display_description).toBe('Low carb');
    expect(ca.body.display_member_notes).toBe('Drink water');
  });

  it('PUT that omits the maps keeps them; {} clears them; an unknown or base locale is a 400', async () => {
    const created = await gym('post', '/nutrition-plan-templates')
      .send({
        name: `${PREFIX}Vegan`,
        translations: { es: `${PREFIX}Vegana`, ca: `${PREFIX}Vegana CA` },
        member_notes_translations: { ca: { member_notes: 'Vitamina B12' } },
      })
      .expect(201);
    const id = created.body.id;

    const kept = await gym('put', `/nutrition-plan-templates/${id}`).send({ status: 'inactive' }).expect(200);
    expect(kept.body.translations).toEqual({ es: `${PREFIX}Vegana`, ca: `${PREFIX}Vegana CA` });
    expect(kept.body.member_notes_translations).toEqual({ ca: { member_notes: 'Vitamina B12' } });

    await gym('put', `/nutrition-plan-templates/${id}`).send({ translations: { fr: 'Végane' } }).expect(400);
    await gym('put', `/nutrition-plan-templates/${id}`).send({ description_translations: { fr: { description: 'x' } } }).expect(400);
    await gym('put', `/nutrition-plan-templates/${id}`).send({ member_notes_translations: { en: { member_notes: 'x' } } }).expect(400);

    const cleared = await gym('put', `/nutrition-plan-templates/${id}`)
      .send({ translations: {}, member_notes_translations: {} })
      .expect(200);
    expect(cleared.body.translations).toEqual({});
    expect(cleared.body.member_notes_translations).toEqual({});

    await gym('put', `/nutrition-plan-templates/${id}`, undefined, otherGymId)
      .send({ translations: { es: 'Ajena' } })
      .expect(404);
  });

  it('the list carries display_name and the name filter matches a translation', async () => {
    await gym('post', '/nutrition-plan-templates')
      .send({ name: `${PREFIX}Mediterranean`, translations: { es: `${PREFIX}Mediterránea` } })
      .expect(201);
    const res = await gym('get', `/nutrition-plan-templates?limit=50&name=${encodeURIComponent('Mediterránea')}`, 'es').expect(200);
    const row = res.body.items.find((r: any) => r.name === `${PREFIX}Mediterranean`);
    expect(row.display_name).toBe(`${PREFIX}Mediterránea`);
  });

  it('Duplicate and Clone copy every map', async () => {
    const created = await gym('post', '/nutrition-plan-templates')
      .send({
        name: `${PREFIX}Bulk`, description: 'Calorie surplus', member_notes: 'Eat often',
        translations: { es: `${PREFIX}Volumen` },
        description_translations: { ca: { description: 'Superàvit calòric' } },
        member_notes_translations: { es: { member_notes: 'Come a menudo' } },
      })
      .expect(201);
    const dup = await gym('post', `/nutrition-plan-templates/${created.body.id}/duplicate`).expect(201);
    expect(dup.body.translations).toEqual({ es: `${PREFIX}Volumen` });
    expect(dup.body.description_translations).toEqual({ ca: { description: 'Superàvit calòric' } });
    expect(dup.body.member_notes_translations).toEqual({ es: { member_notes: 'Come a menudo' } });

    const clone = await gym('post', `/nutrition-plan-templates/${created.body.id}/clone`)
      .send({ name: `${PREFIX}Bulk Clone` })
      .expect(201);
    expect(clone.body.translations).toEqual({ es: `${PREFIX}Volumen` });
    expect(clone.body.member_notes_translations).toEqual({ es: { member_notes: 'Come a menudo' } });
  });

  it('importing a System template copies every translation; a resync moves name/description translations and keeps the notes', async () => {
    const baseId = await createBaseTemplate(`${PREFIX}System Balanced`, 'Balanced plate', 'Sleep well');
    await db.query(
      'INSERT INTO nutrition_plan_template_translations (nutrition_plan_template_id, locale, name) VALUES (?, ?, ?)',
      [baseId, 'es', `${PREFIX}Equilibrada`],
    );
    await db.query(
      'INSERT INTO nutrition_plan_template_description_translations (nutrition_plan_template_id, locale, description) VALUES (?, ?, ?)',
      [baseId, 'ca', 'Plat equilibrat'],
    );
    await db.query(
      'INSERT INTO nutrition_plan_template_member_notes_translations (nutrition_plan_template_id, locale, member_notes) VALUES (?, ?, ?)',
      [baseId, 'es', 'Duerme bien'],
    );

    const imported = await gym('post', '/nutrition-plan-templates/import').send({ baseTemplateIds: [baseId] }).expect(201);
    const copyId = imported.body.imported[0].id;
    expect(imported.body.imported[0].translations).toEqual({ es: `${PREFIX}Equilibrada` });

    const copy = await gym('get', `/nutrition-plan-templates/${copyId}`, 'ca').expect(200);
    expect(copy.body.display_description).toBe('Plat equilibrat');
    expect(copy.body.member_notes_translations).toEqual({ es: { member_notes: 'Duerme bien' } });

    // The gym edits its notes; the System template changes its name and translations.
    await gym('put', `/nutrition-plan-templates/${copyId}`)
      .send({ member_notes_translations: { es: { member_notes: 'Notas del gimnasio' } } })
      .expect(200);
    await db.query('UPDATE nutrition_plan_templates SET name = ? WHERE id = ?', [`${PREFIX}System Balanced v2`, baseId]);
    await db.query(
      'UPDATE nutrition_plan_template_translations SET name = ? WHERE nutrition_plan_template_id = ? AND locale = ?',
      [`${PREFIX}Equilibrada v2`, baseId, 'es'],
    );
    await gym('post', `/nutrition-plan-templates/${copyId}/resync-with-system`).expect(200);
    const after = await gym('get', `/nutrition-plan-templates/${copyId}`, 'es').expect(200);
    expect(after.body.display_name).toBe(`${PREFIX}Equilibrada v2`);
    expect(after.body.display_member_notes).toBe('Notas del gimnasio');

    await gym('get', `/nutrition-plan-templates/${copyId}`, 'es', otherGymId).expect(404);
  });

  it('the languages endpoint answers the configured locales, and 401 without a token', async () => {
    const res = await gym('get', '/nutrition-plan-templates/locales').expect(200);
    expect(res.body.base_locale).toBe('en');
    expect(res.body.translatable).toEqual(expect.arrayContaining(['es', 'ca']));
    await request.get('/nutrition-plan-templates/locales').set('x-gym-id', gymId).expect(401);
  });
});

describe('Base Nutrition Plan Templates (platform)', () => {
  it('superadmin writes every map; the gym-facing /base read reports them', async () => {
    mockUser(superadminUser);
    const created = await gym('post', '/platform/nutrition-plan-templates')
      .send({
        name: `${PREFIX}Base Paleo`, status: 'active',
        translations: { es: `${PREFIX}Paleo ES` },
        member_notes: 'No grains',
        member_notes_translations: { es: { member_notes: 'Sin cereales' } },
      })
      .expect(201);
    baseIds.push(created.body.id);
    expect(created.body.translations).toEqual({ es: `${PREFIX}Paleo ES` });

    const updated = await gym('put', `/platform/nutrition-plan-templates/${created.body.id}`, 'ca')
      .send({ translations: { es: `${PREFIX}Paleo ES`, ca: `${PREFIX}Paleo CA` }, description_translations: { ca: { description: 'Ancestral' } } })
      .expect(200);
    expect(updated.body.display_name).toBe(`${PREFIX}Paleo CA`);
    expect(updated.body.display_description).toBe('Ancestral');
    expect(updated.body.member_notes_translations).toEqual({ es: { member_notes: 'Sin cereales' } });

    const list = await gym('get', `/platform/nutrition-plan-templates?name=${encodeURIComponent('Paleo CA')}`, 'ca').expect(200);
    expect(list.body.map((r: any) => r.id)).toContain(created.body.id);

    mockUser(regularUser);
    const base = await gym('get', '/nutrition-plan-templates/base', 'es').expect(200);
    const row = base.body.find((r: any) => r.id === created.body.id);
    expect(row.display_name).toBe(`${PREFIX}Paleo ES`);
    expect(row.display_member_notes).toBe('Sin cereales');
  });

  it('a non-superadmin cannot write a Base Nutrition Plan Template', async () => {
    await gym('post', '/platform/nutrition-plan-templates').send({ name: `${PREFIX}Nope` }).expect(403);
  });
});
