// While a superadmin impersonates a staff member, the API answers with that
// person's permissions: nothing of the superadmin's own access is left.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, request } from './helpers';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn(async (id: string) => ({
          id, fullName: id, emailAddresses: [],
          publicMetadata: id === 'test-user-id' ? { platform_role: 'superadmin' } : {},
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

let gymId: string;
let memberId: number;
const staff: Record<string, string> = {};

const get = (path: string, as?: string) => {
  const req = request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return as ? req.set('x-impersonate-as', staff[as]) : req;
};

beforeAll(async () => {
  expect(TEST_USER_ID).toBe('test-user-id');
  gymId = await createTestGym();
  for (const role of ['admin', 'accountant', 'trainer_performance']) {
    staff[role] = `impersonated-${role}-${Date.now()}`;
    await db.query('INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, ?)', [staff[role], gymId, role]);
  }
  const { insertId } = await db.query("INSERT INTO members (gym_id, name, email) VALUES (?, 'Member One', ?)", [gymId, `impersonation-${Date.now()}@test.local`]);
  memberId = Number(insertId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('a superadmin impersonating a staff member', () => {
  it('sees on Home only the sections of that person', async () => {
    expect((await get('/dashboard/home')).body.access).toMatchObject({ members: true, payments: true });
    expect((await get('/dashboard/home', 'accountant')).body.access).toEqual({ members: false, classes: false, payments: true });
    expect((await get('/dashboard/home', 'trainer_performance')).body.access.payments).toBe(false);
  });

  it('is refused the Members chart when that person has no Members access', async () => {
    expect((await get('/dashboard/home/membership-trends')).status).toBe(200);
    expect((await get('/dashboard/home/membership-trends', 'accountant')).status).toBe(403);
  });

  it('gets the Member tab counts of that person only', async () => {
    const own = await get(`/members/${memberId}/tab-counts`);
    const seen = await get(`/members/${memberId}/tab-counts`, 'trainer_performance');
    expect([own.status, seen.status]).toEqual([200, 200]);
    expect(own.body.payments).toBe(0);
    expect(seen.body.payments ?? null).toBeNull();
  });

  it('reads the audit log of the gym, never the whole platform\'s, as a Gym Manager', async () => {
    expect((await get('/audit-logs?scope=all')).status).toBe(200);
    expect((await get('/audit-logs', 'admin')).status).toBe(200);
    expect((await get('/audit-logs?scope=all', 'admin')).status).toBe(403);
  });
});
