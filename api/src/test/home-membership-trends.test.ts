// #4281 — the Home New members card (latest 30 days) and its monthly trend chart.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { resolveTimeZone, todayInZone } from '../domain/homeDashboard';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request, snapshotTestAssignment } from './helpers';
import { testAssignmentWrite } from './assignmentFixture';

let gym: string;
let other: string;
let today: string;

const get = (g: string, path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);

async function member(gymId: string, name: string, createdDaysAgo: number): Promise<number> {
  const r = await db.query(
    `INSERT INTO members (gym_id, name, email, created_at) VALUES (?, ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY))`,
    [gymId, name, `${name.replace(/\s/g, '')}-${Date.now()}-${Math.random()}@example.com`, createdDaysAgo],
  );
  return Number(r.insertId);
}

async function plan(gymId: string, memberId: number, status: string, endsAt: string | null): Promise<void> {
  const ums = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, status, starts_at, ends_at) VALUES (?, ?, ?, '2020-01-01', ?)`,
    [gymId, memberId, status, endsAt],
  );
  await ensureTestProductSet(gymId, memberId, ums.insertId);
  await snapshotTestAssignment(Number(ums.insertId));
}

beforeAll(async () => {
  gym = await createTestGym('Trends');
  other = await createTestGym('Trends other');
  await createTestMembership(gym, 'admin');
  await createTestMembership(other, 'admin');
  const zone = resolveTimeZone((await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gym])).rows[0]?.time_zone);
  today = todayInZone(zone);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /dashboard/home — New members card', () => {
  it('counts members registered in the latest 30 days', async () => {
    await member(gym, 'Recent A', 1);
    await member(gym, 'Recent B', 20);
    await member(gym, 'Old', 45);
    const res = await get(gym, '/dashboard/home');
    expect(res.status).toBe(200);
    expect(res.body.cards.new_members).toEqual({ count: 2, days: 30 });
  });
});

describe('GET /dashboard/home/membership-trends', () => {
  it('requires authentication', async () => {
    expect((await request.get('/dashboard/home/membership-trends').set('x-gym-id', gym)).status).toBe(401);
  });

  it('refuses a role that cannot read members', async () => {
    const g = await createTestGym('Trends accountant');
    await createTestMembership(g, 'accountant');
    expect((await get(g, '/dashboard/home/membership-trends')).status).toBe(403);
  });

  it('reports twelve months ending with today, active counts from registration and leave dates', async () => {
    // A member who left: their only plan was cancelled and ended 10 days ago.
    const left = await member(gym, 'Leaver', 40);
    const tenDaysAgo = (await db.query(`SELECT DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 10 DAY), '%Y-%m-%d') AS d`)).rows[0].d;
    await plan(gym, left, 'cancelled', tenDaysAgo);
    // A member still holding a running plan never left.
    const staying = await member(gym, 'Stayer', 40);
    await plan(gym, staying, 'active', null);

    const res = await get(gym, '/dashboard/home/membership-trends');
    expect(res.status).toBe(200);
    expect(res.body.today).toBe(today);
    expect(res.body.months).toHaveLength(12);
    const last = res.body.months[11];
    expect(last.month).toBe(today.slice(0, 7));
    expect(last.active_on).toBe(today);
    // Recent A, Recent B, Old, Stayer — the leaver is gone.
    expect(last.active_members).toBe(4);
    const departures = res.body.months.reduce((n: number, m: any) => n + m.departures, 0);
    expect(departures).toBe(1);
    const registrations = res.body.months.reduce((n: number, m: any) => n + m.registrations, 0);
    expect(registrations).toBe(5);
  });

  it('reports the leave date on the member read', async () => {
    const m = await member(gym, 'Reader', 5);
    expect((await get(gym, `/members/${m}`)).body.leave_date).toBeNull();
    await plan(gym, m, 'cancelled', '2026-01-31');
    expect((await get(gym, `/members/${m}`)).body.leave_date).toBe('2026-01-31');
    await plan(gym, m, 'active', null);
    expect((await get(gym, `/members/${m}`)).body.leave_date).toBeNull();
  });

  it('never counts another gym\'s members', async () => {
    const res = await get(other, '/dashboard/home/membership-trends');
    expect(res.status).toBe(200);
    expect(res.body.months.reduce((n: number, m: any) => n + m.registrations, 0)).toBe(0);
  });
});
