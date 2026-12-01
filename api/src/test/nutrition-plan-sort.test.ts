// #3697 stage 3: the Nutrition Plan lists — a gym's Nutrition Plan Templates,
// Cordel's Base ones and the Assigned Nutrition Plans — sort by the clicked
// header, on the server, so the order holds across pages and filters and each
// value sorts by its own type (Days numerically, dates chronologically).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import {
  request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms,
} from './helpers';

const BASE_PREFIX = 'Zz3697npt ';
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
  owner: string | null, name: string, numDays: number, createdAt: string, description: string | null = null,
): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO nutrition_plan_templates (gym_id, name, description, num_days, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
    [owner, name, description, numDays, createdAt],
  );
  return insertId;
}

async function insertPlan(
  memberId: number, name: string, days: number, start: string, end: string | null, createdAt: string,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date, end_date, created_at)
     VALUES (?, ?, ?, 'active', ?, ?, ?)`,
    [gymId, memberId, name, start, end, createdAt],
  );
  for (let weekday = 0; weekday < days; weekday += 1) {
    await db.query(
      'INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, ?, ?)',
      [gymId, insertId, weekday, weekday],
    );
  }
  return insertId;
}

function list(path: string) {
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).expect(200);
}

const names = (items: Array<{ name: string }>) => items.map((r) => r.name);
const templates = async (query: string) => names((await list(`/nutrition-plan-templates?limit=50&${query}`)).body.items);
const plans = async (query: string) => names((await list(`/member-nutrition-plans?${query}`)).body);

beforeAll(async () => {
  gymId = await createTestGym('NPT Sort Gym');
  await createTestMembership(gymId);

  // Days: Alpha 2, Bravo 7, Charlie 5.
  await insertTemplate(gymId, 'Bravo', 7, '2026-01-01', 'b');
  await insertTemplate(gymId, 'Alpha', 2, '2026-01-03', 'c');
  const charlie = await insertTemplate(gymId, 'Charlie', 5, '2026-01-02', 'a');
  const system = await insertTemplate(null, `${BASE_PREFIX}System`, 0, '2026-01-01');
  baseIds.push(system);
  await db.query('UPDATE nutrition_plan_templates SET cloned_from_id = ? WHERE id = ?', [system, charlie]);
  baseIds.push(await insertTemplate(null, `${BASE_PREFIX}B`, 1, '2026-02-01'));
  baseIds.push(await insertTemplate(null, `${BASE_PREFIX}A`, 4, '2026-02-02'));

  const ann = (await db.query("INSERT INTO members (gym_id, name, email) VALUES (?, 'Ann', ?)", [gymId, `ann-${Date.now()}@t.com`])).insertId;
  const zoe = (await db.query("INSERT INTO members (gym_id, name, email) VALUES (?, 'Zoe', ?)", [gymId, `zoe-${Date.now()}@t.com`])).insertId;
  // Created: P2 newest, then P3, then P1. P3 is open-ended.
  await insertPlan(zoe, 'P1', 1, '2026-03-01', '2026-06-30', '2026-01-01');
  await insertPlan(ann, 'P2', 3, '2026-01-15', '2026-02-28', '2026-01-03');
  await insertPlan(ann, 'P3', 2, '2026-02-10', null, '2026-01-02');
});

afterAll(async () => {
  await db.query('UPDATE nutrition_plan_templates SET cloned_from_id = NULL WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  for (const id of baseIds) await db.query('DELETE FROM nutrition_plan_templates WHERE id = ?', [id]);
  await db.end();
});

describe('GET /nutrition-plan-templates sorting (#3697)', () => {
  it('sorts by name by default', async () => {
    expect(await templates('')).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('sorts Days numerically, in both directions', async () => {
    expect(await templates('sort=days&order=asc')).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(await templates('sort=days&order=desc')).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts Created At chronologically and Description by its text', async () => {
    expect(await templates('sort=created_at&order=desc')).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(await templates('sort=description&order=asc')).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts by the derived Source, a System copy after the Custom templates', async () => {
    expect(await templates('sort=source&order=asc')).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect((await templates('sort=source&order=desc'))[0]).toBe('Charlie');
  });

  it('keeps the order when a filter and pagination apply', async () => {
    const first = await list('/nutrition-plan-templates?sort=days&order=desc&name=a&limit=2&offset=0');
    expect(names(first.body.items)).toEqual(['Bravo', 'Charlie']);
    expect(first.body.total).toBe(3);
    const second = await list('/nutrition-plan-templates?sort=days&order=desc&name=a&limit=2&offset=2');
    expect(names(second.body.items)).toEqual(['Alpha']);
  });

  it('keeps reading the older dir parameter and ignores an unknown column', async () => {
    expect(await templates('sort=name&dir=desc')).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(await templates('sort=nope')).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });
});

describe('GET /platform/nutrition-plan-templates sorting (#3697)', () => {
  it('sorts the Base list by name by default and by Days and Created At on request', async () => {
    mockUser(superadminUser);
    const q = `name=${encodeURIComponent(BASE_PREFIX)}`;
    const base = async (extra: string) => names((await list(`/platform/nutrition-plan-templates?${q}${extra}`)).body);
    expect(await base('')).toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
    expect(await base('&sort=days&order=asc')).toEqual([`${BASE_PREFIX}System`, `${BASE_PREFIX}B`, `${BASE_PREFIX}A`]);
    expect(await base('&sort=created_at&order=desc')).toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
  });
});

describe('GET /member-nutrition-plans sorting (#3697)', () => {
  it('keeps the newest-first order by default', async () => {
    expect(await plans('')).toEqual(['P2', 'P3', 'P1']);
  });

  it('sorts Days by the day count, numerically', async () => {
    expect(await plans('sort=days&order=asc')).toEqual(['P1', 'P3', 'P2']);
    expect(await plans('sort=days&order=desc')).toEqual(['P2', 'P3', 'P1']);
  });

  it('sorts Start Date chronologically and an open-ended End Date last', async () => {
    expect(await plans('sort=start_date&order=asc')).toEqual(['P2', 'P3', 'P1']);
    expect(await plans('sort=end_date&order=asc')).toEqual(['P2', 'P1', 'P3']);
    expect(await plans('sort=end_date&order=desc')).toEqual(['P3', 'P1', 'P2']);
  });

  it('sorts by Member and keeps the order under the member filter', async () => {
    expect((await plans('sort=member&order=desc'))[0]).toBe('P1');
    expect(await plans('member=Ann&sort=name&order=desc')).toEqual(['P3', 'P2']);
  });
});
