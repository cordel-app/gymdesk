// Integration tests for the platform heartbeat and Home's Platform Status (#4874).
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { unlinkClerkAccount } from '../infra/clerk-account-links';
import { createAvailabilityReader } from '../infra/platformAvailability';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const u = `${Date.now()}`;
const ADMIN = 'test-user-id';
const MEMBER = `presence-member-${u}`;
const ACCOUNTANT = `presence-accountant-${u}`;
const conn = (n: number) => n.toString(16).padStart(32, '0');

let gymA: string;
let gymB: string;

type Method = 'get' | 'put' | 'delete';
async function as(userId: string, method: Method, path: string, gym: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as never);
  return request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
}
async function users(gym: string) {
  const res = await as(ADMIN, 'get', '/dashboard/platform-status', gym);
  expect(res.status).toBe(200);
  return { admin: res.body.platforms.admin_app.active_users, members: res.body.platforms.members_app.active_users };
}

const URLS = ['CORDEL_FITNESS_ADMIN_URL', 'CORDEL_FITNESS_MEMBERS_URL'] as const;

beforeAll(async () => {
  for (const name of URLS) vi.stubEnv(name, '');
  gymA = await createTestGym('Presence A');
  gymB = await createTestGym('Presence B');
  await createTestMembership(gymA, 'admin');
  await createTestMembership(gymB, 'admin');
  await createTestMembership(gymA, 'accountant', ACCOUNTANT);
  await createTestMembership(gymA, 'member', MEMBER);
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymA, 'Presence Member', `presence-${u}@example.com`, MEMBER]);
});

beforeEach(async () => {
  await db.query('DELETE FROM gym_presence WHERE gym_id IN (?, ?)', [gymA, gymB]);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await cleanupTestGyms();
  await db.end();
});

describe('platform presence (#4874)', () => {
  it('counts each platform on its own, and disconnecting takes the user off at once', async () => {
    expect(await users(gymA)).toEqual({ admin: 0, members: 0 });
    expect((await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA)).status).toBe(204);
    expect((await as(MEMBER, 'put', `/me/presence/${conn(2)}`, gymA)).status).toBe(204);
    expect(await users(gymA)).toEqual({ admin: 1, members: 1 });

    expect((await as(MEMBER, 'delete', `/me/presence/${conn(2)}`, gymA)).status).toBe(204);
    expect(await users(gymA)).toEqual({ admin: 1, members: 0 });
  });

  it('counts a user with several tabs once, until the last one closes', async () => {
    await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA);
    await as(ADMIN, 'put', `/presence/${conn(2)}`, gymA);
    await as(ACCOUNTANT, 'put', `/presence/${conn(3)}`, gymA);
    expect((await users(gymA)).admin).toBe(2);
    await as(ADMIN, 'delete', `/presence/${conn(1)}`, gymA);
    expect((await users(gymA)).admin).toBe(2);
    await as(ADMIN, 'delete', `/presence/${conn(2)}`, gymA);
    expect((await users(gymA)).admin).toBe(1);
  });

  it('stops counting a connection that went silent, and counts it again on its next heartbeat', async () => {
    await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA);
    await db.query('UPDATE gym_presence SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 5 MINUTE WHERE gym_id = ?', [gymA]);
    expect((await users(gymA)).admin).toBe(0);
    await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA);
    expect((await users(gymA)).admin).toBe(1);
  });

  it('deletes connections abandoned long ago when a new one opens', async () => {
    await as(ACCOUNTANT, 'put', `/presence/${conn(1)}`, gymA);
    await db.query('UPDATE gym_presence SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 2 HOUR WHERE gym_id = ?', [gymA]);
    await as(ADMIN, 'put', `/presence/${conn(2)}`, gymA);
    const { rows } = await db.query('SELECT user_id FROM gym_presence WHERE gym_id = ?', [gymA]);
    expect(rows.map((r: any) => r.user_id)).toEqual([ADMIN]);
  });

  it('forgets the connections of a deleted account', async () => {
    const gone = `presence-gone-${u}`;
    await createTestMembership(gymA, 'front_desk', gone);
    await as(gone, 'put', `/presence/${conn(5)}`, gymA);
    expect((await users(gymA)).admin).toBe(1);
    await unlinkClerkAccount(gone);
    expect((await users(gymA)).admin).toBe(0);
  });

  it('is scoped to the gym: another gym neither counts nor disconnects it', async () => {
    await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA);
    expect((await users(gymB)).admin).toBe(0);
    await as(ADMIN, 'delete', `/presence/${conn(1)}`, gymB);
    expect((await users(gymA)).admin).toBe(1);
    // The accountant works only in gym A.
    expect((await as(ACCOUNTANT, 'put', `/presence/${conn(4)}`, gymB)).status).toBe(403);
    expect((await users(gymB)).admin).toBe(0);
  });

  it('never disconnects another user who guesses the connection id', async () => {
    await as(ADMIN, 'put', `/presence/${conn(1)}`, gymA);
    await as(ACCOUNTANT, 'delete', `/presence/${conn(1)}`, gymA);
    expect((await users(gymA)).admin).toBe(1);
  });

  it('controls access', async () => {
    expect((await request.get('/dashboard/platform-status').set('x-gym-id', gymA)).status).toBe(401);
    expect((await request.put(`/presence/${conn(1)}`).set('x-gym-id', gymA)).status).toBe(401);
    expect((await request.put(`/me/presence/${conn(1)}`).set('x-gym-id', gymA)).status).toBe(401);
    // A member is not on the Admin App, and neither a member nor an accountant reads the card.
    expect((await as(MEMBER, 'put', `/presence/${conn(1)}`, gymA)).status).toBe(403);
    expect((await as(MEMBER, 'get', '/dashboard/platform-status', gymA)).status).toBe(403);
    expect((await as(ACCOUNTANT, 'get', '/dashboard/platform-status', gymA)).status).toBe(403);
    expect((await as(ADMIN, 'put', '/presence/not-an-id', gymA)).status).toBe(400);
  });

  it('answers counts and states only, with no identity', async () => {
    await as(MEMBER, 'put', `/me/presence/${conn(2)}`, gymA);
    const res = await as(ADMIN, 'get', '/dashboard/platform-status', gymA);
    expect(res.body).toEqual({
      platforms: { admin_app: { status: 'unknown', active_users: 0 }, members_app: { status: 'unknown', active_users: 1 } },
    });
  });

  it('reports a count it cannot read as unknown, not zero', async () => {
    const real = db.query.bind(db);
    const spy = vi.spyOn(db, 'query').mockImplementation(((sql: string, params?: any[]) => (
      sql.includes('COUNT(DISTINCT user_id)') ? Promise.reject(new Error('down')) : real(sql, params))) as never);
    try {
      expect(await users(gymA)).toEqual({ admin: null, members: null });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('platform availability (#4874)', () => {
  beforeEach(() => { vi.stubEnv('CORDEL_FITNESS_ADMIN_URL', 'https://admin.example.test'); });
  afterEach(() => { vi.unstubAllGlobals(); vi.stubEnv('CORDEL_FITNESS_ADMIN_URL', ''); });

  it('is online on any answer below 500, a redirect included', async () => {
    for (const [status, expected] of [[200, 'online'], [307, 'online'], [500, 'offline'], [503, 'offline']] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })));
      expect(await createAvailabilityReader()('admin_app')).toBe(expected);
    }
  });

  it('is offline when nothing answers, and unknown when no address is set', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await createAvailabilityReader()('admin_app')).toBe('offline');
    expect(await createAvailabilityReader()('members_app')).toBe('unknown');
  });

  it('asks the app once for every viewer of a short period, then again', async () => {
    let clock = 0;
    let status = 200;
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal('fetch', fetchMock);
    const read = createAvailabilityReader(() => clock);
    await Promise.all([read('admin_app'), read('admin_app')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    status = 503;
    clock = 60_000;
    expect(await read('admin_app')).toBe('offline');
  });
});
