// #3888: the Plans list's name search, alone and with the Status and Center
// filters, in any language, tenant-scoped.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let centerA: number;
const ids: Record<string, number> = {};

const get = (path: string, gym = gymId, locale = 'en') =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).set('x-locale', locale);

async function plan(name: string, body: Record<string, unknown> = {}, gym = gymId): Promise<number> {
  const res = await request.post('/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym)
    .send({ name, ...body });
  expect(res.status).toBe(201);
  return res.body.id;
}

const names = (res: { body: { name: string }[] }) => res.body.map((p) => p.name).sort();

beforeAll(async () => {
  gymId = await createTestGym('Plan Name Search Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Name Search Other Gym');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerA } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Alpha', 'active')`, [gymId]));
  ids.premium = await plan('Premium Anual', { location: centerA, lifecycle_status: 'active' });
  ids.basic = await plan('Básico Mensual', { location: 'online', lifecycle_status: 'active' });
  ids.family = await plan('Familia Premium', { location: centerA });
  ids.literal = await plan('Promo 100%_off');
  await plan('Premium Elsewhere', {}, otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /membership-plans?q=', () => {
  it('matches a substring of the name, case-insensitively', async () => {
    const res = await get('/membership-plans?q=premium');
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['Familia Premium', 'Premium Anual']);
  });

  it('matches whatever the UI language is, and ignores accents', async () => {
    for (const locale of ['en', 'es', 'ca']) {
      const res = await get('/membership-plans?q=basico', gymId, locale);
      expect(names(res)).toEqual(['Básico Mensual']);
    }
  });

  it('lists every plan for a blank search and treats wildcards literally', async () => {
    expect((await get('/membership-plans?q=%20%20')).body).toHaveLength(4);
    expect(names(await get(`/membership-plans?q=${encodeURIComponent('%_')}`))).toEqual(['Promo 100%_off']);
    expect((await get(`/membership-plans?q=${encodeURIComponent('_')}`)).body.map((p: { id: number }) => p.id)).toEqual([ids.literal]);
  });

  it('combines with the Status and Center filters', async () => {
    expect(names(await get(`/membership-plans?q=premium&location=${centerA}&lifecycle_status=active`))).toEqual(['Premium Anual']);
    expect(names(await get('/membership-plans?q=premium&location=online'))).toEqual([]);
  });

  it("never returns another gym's plans", async () => {
    expect(names(await get('/membership-plans?q=elsewhere'))).toEqual([]);
  });
});
