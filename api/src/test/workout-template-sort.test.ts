// #3697 stage 2: the Workout Templates lists (a gym's own and Cordel's Base
// one) sort by the clicked header, on the server, so the order holds across
// pages and filters and each value sorts by its own type — Blocks by the live
// block count, Created At chronologically, Name by the localized name shown.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import {
  request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms,
} from './helpers';

const BASE_PREFIX = 'Zz3697wt ';
let gymId: string;
const baseIds: number[] = [];

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockUser(user: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(user as any);
}

beforeEach(() => { mockUser(regularUser); });

async function insertTemplate(
  owner: string | null, name: string, blocks: number, createdAt: string, description: string | null = null,
): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO workout_templates (gym_id, name, description, status, created_at) VALUES (?, ?, ?, 'active', ?)",
    [owner, name, description, createdAt],
  );
  for (let i = 1; i <= blocks; i += 1) {
    await db.query(
      "INSERT INTO workout_template_blocks (gym_id, workout_template_id, position, name, type) VALUES (?, ?, ?, 'B', 'Standard')",
      [owner, insertId, i],
    );
  }
  return insertId;
}

function list(path: string, locale?: string) {
  const req = request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return (locale ? req.set('x-locale', locale) : req).expect(200);
}

const gymList = (query: string, locale?: string) => list(`/workout-templates?limit=50&${query}`, locale);
const names = (res: { body: { items: Array<{ name: string }> } }) => res.body.items.map((r) => r.name);

let systemTemplateId: number;

beforeAll(async () => {
  gymId = await createTestGym('WT Sort Gym');
  await createTestMembership(gymId);
  // Blocks: Alpha 2, Bravo 10, Charlie 3 — lexicographic order would put 10 first.
  await insertTemplate(gymId, 'Bravo', 10, '2026-01-01', 'b');
  const alpha = await insertTemplate(gymId, 'Alpha', 2, '2026-01-03', 'c');
  const charlie = await insertTemplate(gymId, 'Charlie', 3, '2026-01-02', 'a');
  // Alpha reads "Zulu" in Catalan, so a Catalan list puts it last.
  await db.query(
    "INSERT INTO workout_template_translations (workout_template_id, locale, name) VALUES (?, 'ca', 'Zulu')",
    [alpha],
  );
  systemTemplateId = await insertTemplate(null, `${BASE_PREFIX}System`, 0, '2026-01-01');
  baseIds.push(systemTemplateId);
  await db.query('UPDATE workout_templates SET cloned_from_id = ? WHERE id = ?', [systemTemplateId, charlie]);

  baseIds.push(await insertTemplate(null, `${BASE_PREFIX}B`, 1, '2026-02-01'));
  baseIds.push(await insertTemplate(null, `${BASE_PREFIX}A`, 4, '2026-02-02'));
});

afterAll(async () => {
  await db.query('UPDATE workout_templates SET cloned_from_id = NULL WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  for (const id of baseIds) {
    await db.query('DELETE FROM workout_template_blocks WHERE workout_template_id = ?', [id]);
    await db.query('DELETE FROM workout_templates WHERE id = ?', [id]);
  }
  await db.end();
});

describe('GET /workout-templates sorting (#3697)', () => {
  it('sorts by name by default', async () => {
    expect(names(await gymList(''))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('sorts Blocks numerically by the live block count, in both directions', async () => {
    expect(names(await gymList('sort=blocks&order=asc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await gymList('sort=blocks&order=desc'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts Created At chronologically and Description by its text', async () => {
    expect(names(await gymList('sort=created_at&order=desc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await gymList('sort=description&order=asc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts Name by the localized name the row shows', async () => {
    expect(names(await gymList('sort=name&order=asc', 'ca'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts by the derived Source, a System copy after the Custom templates', async () => {
    expect(names(await gymList('sort=source&order=asc'))).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(names(await gymList('sort=source&order=desc'))[0]).toBe('Charlie');
  });

  it('keeps the order when a filter and pagination apply', async () => {
    const first = await list('/workout-templates?sort=blocks&order=desc&name=a&limit=2&offset=0');
    expect(names(first)).toEqual(['Bravo', 'Charlie']);
    expect(first.body.total).toBe(3);
    expect(names(await list('/workout-templates?sort=blocks&order=desc&name=a&limit=2&offset=2'))).toEqual(['Alpha']);
  });

  it('keeps reading the older dir parameter and ignores an unknown column', async () => {
    expect(names(await gymList('sort=name&dir=desc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(names(await gymList('sort=nope'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });
});

describe('GET /platform/workout-templates sorting (#3697)', () => {
  const baseNames = (res: { body: { items: Array<{ name: string }> } }) =>
    names(res).filter((n) => n.startsWith(BASE_PREFIX));

  it('sorts the Base list by name by default and by block count on request', async () => {
    mockUser(superadminUser);
    const q = `name=${encodeURIComponent(BASE_PREFIX)}&limit=100`;
    expect(baseNames(await list(`/platform/workout-templates?${q}`)))
      .toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
    expect(baseNames(await list(`/platform/workout-templates?${q}&sort=blocks&order=desc`)))
      .toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
    expect(baseNames(await list(`/platform/workout-templates?${q}&sort=blocks&order=asc`)))
      .toEqual([`${BASE_PREFIX}System`, `${BASE_PREFIX}B`, `${BASE_PREFIX}A`]);
    expect(baseNames(await list(`/platform/workout-templates?${q}&sort=created_at&order=desc`)))
      .toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
  });
});
