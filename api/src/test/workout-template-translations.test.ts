// #3604 stage 1 — multilingual Workout Template names, following Base
// Exercises (#967): `workout_templates.name` is the base value and fallback,
// `workout_template_translations` (migration 502) holds one row per locale, and
// every read reports `display_name` for the caller's `x-locale` beside the
// stored `translations` map.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const PREFIX = 'Zz3604 ';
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

function platform(method: 'get' | 'post' | 'put', path: string, locale?: string) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return locale ? req.set('x-locale', locale) : req;
}

async function createBaseTemplate(name: string, translations: Record<string, string> = {}): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO workout_templates (gym_id, name, status) VALUES (NULL, ?, 'active')",
    [name],
  );
  baseIds.push(insertId);
  for (const [locale, value] of Object.entries(translations)) {
    await db.query(
      'INSERT INTO workout_template_translations (workout_template_id, locale, name) VALUES (?, ?, ?)',
      [insertId, locale, value],
    );
  }
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('WT Translations Gym');
  otherGymId = await createTestGym('WT Translations Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  if (baseIds.length) {
    await db.query(`DELETE FROM workout_templates WHERE id IN (${baseIds.map(() => '?').join(',')})`, baseIds);
  }
  await db.end();
});

describe('gym Workout Templates', () => {
  it('stores translations on create and resolves display_name per locale, falling back to the base name', async () => {
    const res = await gym('post', '/workout-templates')
      .send({ name: `${PREFIX}Upper Body`, translations: { es: `${PREFIX}Tren superior` } })
      .expect(201);
    expect(res.body.name).toBe(`${PREFIX}Upper Body`);
    expect(res.body.translations).toEqual({ es: `${PREFIX}Tren superior` });

    const es = await gym('get', `/workout-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_name).toBe(`${PREFIX}Tren superior`);
    expect(es.body.name).toBe(`${PREFIX}Upper Body`);

    const ca = await gym('get', `/workout-templates/${res.body.id}`, 'ca').expect(200);
    expect(ca.body.display_name).toBe(`${PREFIX}Upper Body`);
    expect(ca.body.translations).toEqual({ es: `${PREFIX}Tren superior` });
  });

  it('PUT that omits translations keeps them; {} clears them; an unknown locale is a 400', async () => {
    const created = await gym('post', '/workout-templates')
      .send({ name: `${PREFIX}Legs`, translations: { es: `${PREFIX}Piernas`, ca: `${PREFIX}Cames` } })
      .expect(201);
    const id = created.body.id;

    const kept = await gym('put', `/workout-templates/${id}`).send({ notes: 'x' }).expect(200);
    expect(kept.body.translations).toEqual({ es: `${PREFIX}Piernas`, ca: `${PREFIX}Cames` });

    await gym('put', `/workout-templates/${id}`).send({ translations: { fr: 'Jambes' } }).expect(400);

    const replaced = await gym('put', `/workout-templates/${id}`).send({ translations: { ca: `${PREFIX}Cames 2` } }).expect(200);
    expect(replaced.body.translations).toEqual({ ca: `${PREFIX}Cames 2` });

    const cleared = await gym('put', `/workout-templates/${id}`).send({ translations: {} }).expect(200);
    expect(cleared.body.translations).toEqual({});
  });

  it('paginated list carries display_name and the name filter matches a translation', async () => {
    await gym('post', '/workout-templates')
      .send({ name: `${PREFIX}Core`, translations: { es: `${PREFIX}Abdominales` } })
      .expect(201);
    const res = await gym('get', `/workout-templates?limit=50&name=${encodeURIComponent('Abdominales')}`, 'es').expect(200);
    const row = res.body.items.find((r: any) => r.name === `${PREFIX}Core`);
    expect(row.display_name).toBe(`${PREFIX}Abdominales`);
    expect(row.translations).toEqual({ es: `${PREFIX}Abdominales` });
  });

  it('Duplicate copies the translations', async () => {
    const created = await gym('post', '/workout-templates')
      .send({ name: `${PREFIX}Back`, translations: { es: `${PREFIX}Espalda` } })
      .expect(201);
    const dup = await gym('post', `/workout-templates/${created.body.id}/duplicate`).expect(201);
    expect(dup.body.translations).toEqual({ es: `${PREFIX}Espalda` });
  });

  it('import copies a System template\'s translations and the copy is not visible to another gym', async () => {
    const baseId = await createBaseTemplate(`${PREFIX}System Full Body`, { es: `${PREFIX}Cuerpo completo` });
    const imported = await gym('post', '/workout-templates/import').send({ baseTemplateIds: [baseId] }).expect(201);
    const copyId = imported.body.imported?.[0] ?? imported.body.created?.[0];
    expect(copyId).toBeTruthy();
    const copy = await gym('get', `/workout-templates/${copyId}`, 'es').expect(200);
    expect(copy.body.display_name).toBe(`${PREFIX}Cuerpo completo`);

    await gym('get', `/workout-templates/${copyId}`, 'es', otherGymId).expect(404);
  });

  it('rejects unauthenticated requests', async () => {
    await request.get('/workout-templates').set('x-gym-id', gymId).expect(401);
  });
});

describe('Base Workout Templates (platform)', () => {
  it('superadmin creates and edits translations; the gym-facing /base read reports them', async () => {
    mockUser(superadminUser);
    const created = await platform('post', '/platform/workout-templates')
      .send({ name: `${PREFIX}Base Push`, translations: { es: `${PREFIX}Empuje` } })
      .expect(201);
    baseIds.push(created.body.id);
    expect(created.body.translations).toEqual({ es: `${PREFIX}Empuje` });

    const updated = await platform('put', `/platform/workout-templates/${created.body.id}`, 'ca')
      .send({ translations: { es: `${PREFIX}Empuje`, ca: `${PREFIX}Empenta` } })
      .expect(200);
    expect(updated.body.display_name).toBe(`${PREFIX}Empenta`);

    const list = await platform('get', `/platform/workout-templates?name=${encodeURIComponent('Empenta')}`, 'ca').expect(200);
    expect(list.body.items.map((r: any) => r.id)).toContain(created.body.id);

    mockUser(regularUser);
    const base = await gym('get', '/workout-templates/base', 'es').expect(200);
    const row = base.body.find((r: any) => r.id === created.body.id);
    expect(row.display_name).toBe(`${PREFIX}Empuje`);
  });

  it('a non-superadmin cannot write a Base Workout Template', async () => {
    await platform('post', '/platform/workout-templates').send({ name: `${PREFIX}Nope` }).expect(403);
  });
});

// #3604 stage 3 — the languages the Admin's globe editor offers.
describe('GET /workout-templates/locales and /platform/workout-templates/locales', () => {
  it('answers the configured languages on the gym router', async () => {
    const res = await gym('get', '/workout-templates/locales');
    expect(res.status).toBe(200);
    expect(res.body.base_locale).toBe('en');
    expect(res.body.locales).toEqual(expect.arrayContaining(['en', 'es', 'ca']));
    expect(res.body.translatable).not.toContain('en');
  });

  it('answers the same on the platform router to a superadmin, and 403 to anyone else', async () => {
    const denied = await platform('get', '/platform/workout-templates/locales');
    expect(denied.status).toBe(403);
    mockUser(superadminUser);
    const res = await platform('get', '/platform/workout-templates/locales');
    expect(res.status).toBe(200);
    expect(res.body.base_locale).toBe('en');
    expect(res.body.translatable).toEqual(expect.arrayContaining(['es', 'ca']));
  });

  it('401 without a token', async () => {
    const res = await request.get('/workout-templates/locales').set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});
