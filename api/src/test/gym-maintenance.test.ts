// #3614: a gym in Maintenance cannot be used from the Admin App or the Members
// App until a superadmin changes its status back by hand.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const superadmin = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin', emailAddresses: [], primaryEmailAddressId: null };
const staff = { publicMetadata: {}, fullName: 'Gym Staff', firstName: 'Gym', lastName: 'Staff', emailAddresses: [], primaryEmailAddressId: null };
const mockGetUser = vi.hoisted(() => vi.fn());

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: { getUser: mockGetUser, getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }) },
      invitations: { createInvitation: vi.fn(), revokeInvitation: vi.fn() },
      emailAddresses: { getEmailAddress: vi.fn() },
    })),
  };
});

let gymId: string;
let gymName: string;
const headers = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const END = '2026-12-01T10:30:00.000Z';

beforeAll(async () => {
  gymName = `Maintenance Gym ${Date.now()}`;
  gymId = await createTestGym(gymName);
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

beforeEach(() => {
  mockGetUser.mockReset();
  mockGetUser.mockResolvedValue(superadmin);
});

const putGym = (body: Record<string, unknown>) =>
  request.put(`/platform/gyms/${gymId}`).set('Authorization', TEST_AUTH_HEADER).send(body);

describe('setting a gym to Maintenance', () => {
  it('requires an expected end date-and-time with its offset', async () => {
    expect((await putGym({ status: 'maintenance' })).status).toBe(400);
    expect((await putGym({ status: 'maintenance', maintenance_until: null })).status).toBe(400);
    expect((await putGym({ status: 'maintenance', maintenance_until: '2026-12-01T10:30' })).status).toBe(400);
    expect((await putGym({ status: 'paused' })).status).toBe(400);
    expect((await putGym({ status: 'active', maintenance_until: END })).status).toBe(400);
  });

  it('stores the status and the end, and lists the gym under the maintenance filter', async () => {
    const res = await putGym({ status: 'maintenance', maintenance_until: END });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('maintenance');
    expect(new Date(res.body.maintenance_until).toISOString()).toBe(END);
    const list = await request.get('/platform/gyms?status=maintenance').set('Authorization', TEST_AUTH_HEADER);
    expect(list.body.map((g: any) => g.id)).toContain(gymId);
  });

  it('keeps the end on an unrelated edit and lets it be changed alone', async () => {
    expect((await putGym({ description: 'Works' })).body.status).toBe('maintenance');
    const later = '2026-12-02T08:00:00.000Z';
    const res = await putGym({ maintenance_until: later });
    expect(res.status).toBe(200);
    expect(new Date(res.body.maintenance_until).toISOString()).toBe(later);
    await putGym({ maintenance_until: END });
  });
});

describe('while the gym is in Maintenance', () => {
  it('a staff user of the gym is refused with the maintenance answer', async () => {
    mockGetUser.mockResolvedValue(staff);
    const res = await request.get('/members').set(headers());
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'gym_maintenance', gym_name: gymName, maintenance_until: END });
    expect(res.body.time_zone).toBeTruthy();
  });

  it('a member is refused on Members App routes, but may remove a push token', async () => {
    mockGetUser.mockResolvedValue(staff);
    await db.query("UPDATE gym_memberships SET role = 'member' WHERE gym_id = ? AND user_id = 'test-user-id'", [gymId]);
    try {
      expect((await request.get('/me/profile').set(headers())).status).toBe(503);
      expect((await request.delete('/me/devices/some-token').set(headers())).status).not.toBe(503);
    } finally {
      await db.query("UPDATE gym_memberships SET role = 'admin' WHERE gym_id = ? AND user_id = 'test-user-id'", [gymId]);
    }
  });

  it('a superadmin acting as themselves still reaches the gym', async () => {
    expect((await request.get('/members').set(headers())).status).toBe(200);
  });

  it('reaching the expected end does not end the Maintenance', async () => {
    await db.query("UPDATE gyms SET maintenance_until = '2020-01-01 00:00:00' WHERE id = ?", [gymId]);
    mockGetUser.mockResolvedValue(staff);
    expect((await request.get('/members').set(headers())).status).toBe(503);
    const { rows } = await db.query<{ status: string }>('SELECT status FROM gyms WHERE id = ?', [gymId]);
    expect(rows[0].status).toBe('maintenance');
  });

  it('a manual return to Active restores the gym and clears the end', async () => {
    const res = await putGym({ status: 'active' });
    expect(res.status).toBe(200);
    expect(res.body.maintenance_until).toBeNull();
    mockGetUser.mockResolvedValue(staff);
    expect((await request.get('/members').set(headers())).status).toBe(200);
  });
});
