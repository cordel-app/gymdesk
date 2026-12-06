// #3986: the Plans list's Status filter takes one status or a comma-separated
// list ("Active, Draft", the page's default), tenant-scoped.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { parsePlanStatusFilter } from '../api/membership-plans';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;

const get = (path: string, gym = gymId) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

const names = (res: { body: { name: string }[] }) => res.body.map((p) => p.name).sort();

async function plan(name: string, status: string, gym = gymId): Promise<void> {
  await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, created_by)
     VALUES (?, ?, ?, 'staff_only', '1', 'Test')`,
    [gym, name, status],
  );
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Status Filter Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Status Filter Other Gym');
  await createTestMembership(otherGymId, 'admin');
  await plan('A Active', 'active');
  await plan('B Draft', 'draft');
  await plan('C Paused', 'paused');
  await plan('D Inactive', 'inactive');
  await plan('Other Active', 'active', otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /membership-plans?lifecycle_status=', () => {
  it('lists Active and Draft plans only for the combined option', async () => {
    const res = await get('/membership-plans?lifecycle_status=active,draft');
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['A Active', 'B Draft']);
  });

  it('keeps every single status matching exactly as before', async () => {
    expect(names(await get('/membership-plans?lifecycle_status=active'))).toEqual(['A Active']);
    expect(names(await get('/membership-plans?lifecycle_status=draft'))).toEqual(['B Draft']);
    expect(names(await get('/membership-plans?lifecycle_status=paused'))).toEqual(['C Paused']);
    expect(names(await get('/membership-plans?lifecycle_status=inactive'))).toEqual(['D Inactive']);
  });

  it('lists every plan of the gym with no status', async () => {
    expect(names(await get('/membership-plans'))).toEqual(['A Active', 'B Draft', 'C Paused', 'D Inactive']);
  });

  it('never lists another gym\'s plans', async () => {
    expect(names(await get('/membership-plans?lifecycle_status=active,draft', otherGymId))).toEqual(['Other Active']);
  });
});

describe('parsePlanStatusFilter', () => {
  it('splits, trims and de-duplicates the list', () => {
    expect(parsePlanStatusFilter('active, draft,,active')).toEqual(['active', 'draft']);
    expect(parsePlanStatusFilter('')).toEqual([]);
    expect(parsePlanStatusFilter(undefined)).toEqual([]);
  });
});
