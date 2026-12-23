// #3868: the Assigned Training Plans and Assigned Nutrition Plans lists take a
// combined ?status=active,draft (the Admin's default *Active + Draft*).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
const nutrition: Record<string, number> = {};
const training: Record<string, number> = {};

beforeAll(async () => {
  gymId = await createTestGym('Assigned Status Filter Gym');
  otherGymId = await createTestGym('Assigned Status Filter Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Status Filter Member', ?)`,
    [gymId, `status-filter-${Date.now()}@test.com`],
  );
  memberId = insertId;
  for (const status of ['active', 'draft', 'completed']) {
    const n = await db.query(
      `INSERT INTO member_nutrition_plans (gym_id, member_id, name, start_date, end_date, status, created_by)
       VALUES (?, ?, ?, '2026-01-01', ?, ?, 'test')`,
      [gymId, memberId, `NP ${status}`, status === 'completed' ? '2026-02-01' : null, status],
    );
    nutrition[status] = n.insertId;
  }
  for (const status of ['active', 'draft', 'completed', 'expired']) {
    const tp = await db.query(
      `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date, end_date, created_by)
       VALUES (?, ?, ?, ?, '2026-01-01', ?, 'test')`,
      [gymId, memberId, `TP ${status}`, status, ['completed', 'expired'].includes(status) ? '2026-02-01' : null],
    );
    training[status] = tp.insertId;
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const get = (path: string, gym = gymId) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

describe('GET /member-nutrition-plans ?status=', () => {
  it('lists Active and Draft plans for active,draft', async () => {
    const res = await get(`/member-nutrition-plans?member_id=${memberId}&status=active,draft`);
    expect(res.status).toBe(200);
    expect(res.body.map((p: any) => p.id).sort()).toEqual([nutrition.active, nutrition.draft].sort());
  });

  it('still takes a single status', async () => {
    const res = await get(`/member-nutrition-plans?member_id=${memberId}&status=completed`);
    expect(res.status).toBe(200);
    expect(res.body.map((p: any) => p.id)).toEqual([nutrition.completed]);
  });

  it('refuses a combination naming a status outside the listable set', async () => {
    for (const q of ['active,deleted', ',']) {
      const res = await get(`/member-nutrition-plans?status=${q}`);
      expect(res.status).toBe(400);
    }
  });

  it("does not list another gym's plans", async () => {
    const res = await get('/member-nutrition-plans?status=active,draft', otherGymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('GET /training-plans ?status=', () => {
  const ids = (body: any) => (Array.isArray(body) ? body : body.items).map((p: any) => p.id).sort();

  it('lists Active and Draft plans for active,draft', async () => {
    const res = await get(`/training-plans?member_id=${memberId}&status=active,draft`);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([training.active, training.draft].sort());
  });

  it('still takes a single status', async () => {
    const res = await get(`/training-plans?member_id=${memberId}&status=expired`);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([training.expired]);
  });

  it('refuses a combination naming an unknown status', async () => {
    const res = await get('/training-plans?status=active,bogus');
    expect(res.status).toBe(400);
  });
});
