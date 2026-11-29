// #3604 stage 2 — multilingual Workout Template descriptions, following Base
// Exercises (#1419): `workout_templates.description` is the base value and
// fallback, `workout_template_description_translations` (migration 503) holds
// one row per locale, and every read reports `display_description` for the
// caller's `x-locale` beside the stored `description_translations` map.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const PREFIX = 'Zz3604d ';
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

async function createBaseTemplate(name: string, description: string, translations: Record<string, { description: string }>): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO workout_templates (gym_id, name, description, status) VALUES (NULL, ?, ?, 'active')",
    [name, description],
  );
  baseIds.push(insertId);
  for (const [locale, value] of Object.entries(translations)) {
    await db.query(
      'INSERT INTO workout_template_description_translations (workout_template_id, locale, description) VALUES (?, ?, ?)',
      [insertId, locale, value.description],
    );
  }
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('WT Description Translations Gym');
  otherGymId = await createTestGym('WT Description Translations Other Gym');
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

describe('gym Workout Template descriptions', () => {
  it('stores description translations on create and resolves display_description, falling back to the base one', async () => {
    const res = await gym('post', '/workout-templates')
      .send({
        name: `${PREFIX}Upper`,
        description: 'Chest and back',
        description_translations: { es: { description: 'Pecho y espalda' } },
      })
      .expect(201);
    expect(res.body.description).toBe('Chest and back');
    expect(res.body.description_translations).toEqual({ es: { description: 'Pecho y espalda' } });

    const es = await gym('get', `/workout-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_description).toBe('Pecho y espalda');
    expect(es.body.description).toBe('Chest and back');

    const ca = await gym('get', `/workout-templates/${res.body.id}`, 'ca').expect(200);
    expect(ca.body.display_description).toBe('Chest and back');

    const list = await gym('get', '/workout-templates?limit=50', 'es').expect(200);
    const row = list.body.items.find((r: any) => r.id === res.body.id);
    expect(row.display_description).toBe('Pecho y espalda');
  });

  it('a template with no translations reads {} and its base description in every locale', async () => {
    const res = await gym('post', '/workout-templates').send({ name: `${PREFIX}Plain`, description: 'Base only' }).expect(201);
    expect(res.body.description_translations).toEqual({});
    const es = await gym('get', `/workout-templates/${res.body.id}`, 'es').expect(200);
    expect(es.body.display_description).toBe('Base only');
  });

  it('PUT that omits the field keeps the rows, {} clears them, and a bad payload is a 400', async () => {
    const created = await gym('post', '/workout-templates')
      .send({
        name: `${PREFIX}Legs`,
        description: 'Legs day',
        description_translations: { es: { description: 'Día de pierna' }, ca: { description: 'Dia de cames' } },
      })
      .expect(201);
    const id = created.body.id;

    const kept = await gym('put', `/workout-templates/${id}`).send({ description: 'Leg day' }).expect(200);
    expect(kept.body.description).toBe('Leg day');
    expect(kept.body.description_translations).toEqual({
      es: { description: 'Día de pierna' }, ca: { description: 'Dia de cames' },
    });

    await gym('put', `/workout-templates/${id}`).send({ description_translations: { fr: { description: 'x' } } }).expect(400);
    await gym('put', `/workout-templates/${id}`).send({ description_translations: { en: { description: 'x' } } }).expect(400);
    await gym('put', `/workout-templates/${id}`).send({ description_translations: { es: 'x' } }).expect(400);

    // A blank locale loses its row; the others are replaced.
    const replaced = await gym('put', `/workout-templates/${id}`)
      .send({ description_translations: { es: { description: '  ' }, ca: { description: 'Cames' } } })
      .expect(200);
    expect(replaced.body.description_translations).toEqual({ ca: { description: 'Cames' } });

    const cleared = await gym('put', `/workout-templates/${id}`).send({ description_translations: {} }).expect(200);
    expect(cleared.body.description_translations).toEqual({});
  });

  it('Duplicate copies the description translations', async () => {
    const created = await gym('post', '/workout-templates')
      .send({ name: `${PREFIX}Back`, description: 'Back', description_translations: { es: { description: 'Espalda' } } })
      .expect(201);
    const dup = await gym('post', `/workout-templates/${created.body.id}/duplicate`).expect(201);
    expect(dup.body.description_translations).toEqual({ es: { description: 'Espalda' } });
  });

  it('import copies a System template\'s description translations; resync replaces them with the System ones', async () => {
    const baseId = await createBaseTemplate(`${PREFIX}System Full Body`, 'Full body', { es: { description: 'Cuerpo completo' } });
    const imported = await gym('post', '/workout-templates/import').send({ baseTemplateIds: [baseId] }).expect(201);
    const copyId = imported.body.imported?.[0] ?? imported.body.created?.[0];
    expect(copyId).toBeTruthy();
    const copy = await gym('get', `/workout-templates/${copyId}`, 'es').expect(200);
    expect(copy.body.display_description).toBe('Cuerpo completo');
    await gym('get', `/workout-templates/${copyId}`, 'es', otherGymId).expect(404);

    // The gym edits its copy; resync brings back the System description and its translations.
    await gym('put', `/workout-templates/${copyId}`)
      .send({ description: 'Mine', description_translations: { ca: { description: 'Meu' } } })
      .expect(200);
    const resync = await gym('post', `/workout-templates/${copyId}/resync-with-system`).expect(200);
    expect(resync.body.template.description).toBe('Full body');
    expect(resync.body.template.description_translations).toEqual({ es: { description: 'Cuerpo completo' } });
  });
});

describe('Base Workout Template descriptions (platform)', () => {
  it('superadmin creates and edits description translations; a non-superadmin is refused', async () => {
    mockUser(superadminUser);
    const created = await gym('post', '/platform/workout-templates')
      .send({ name: `${PREFIX}Base Push`, description: 'Push', description_translations: { es: { description: 'Empuje' } } })
      .expect(201);
    baseIds.push(created.body.id);
    expect(created.body.description_translations).toEqual({ es: { description: 'Empuje' } });

    const updated = await gym('put', `/platform/workout-templates/${created.body.id}`, 'ca')
      .send({ description_translations: { ca: { description: 'Empenta' } } })
      .expect(200);
    expect(updated.body.display_description).toBe('Empenta');
    expect(updated.body.description_translations).toEqual({ ca: { description: 'Empenta' } });

    mockUser(regularUser);
    await gym('put', `/platform/workout-templates/${created.body.id}`)
      .send({ description_translations: {} })
      .expect(403);
  });
});
