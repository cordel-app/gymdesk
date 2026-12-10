// Integration tests for the Organization dashboard (#4219): members, staff and
// held events per center, and the family count, against the real stack.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership,
  request, legacyAssignmentQuery, legacyChildQuery,
} from './helpers';

const PATH = '/organization/dashboard/summary';
const u = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const get = (gym: string) => request.get(PATH).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function center(gym: string, name: string, extra = ''): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO centers (gym_id, name, status${extra ? ', deleted_at' : ''}) VALUES (?, ?, 'active'${extra ? ', NOW()' : ''})`,
    [gym, name]);
  return Number(insertId);
}

async function member(gym: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'OD Member', `od-${u()}@test.com`]);
  return Number(insertId);
}

/** A live plan for `memberId` with the given center access. */
async function planFor(gym: string, memberId: number, mode: string, centerIds: number[] = []): Promise<void> {
  const mp = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode)
     VALUES (?, ?, 'active', 'staff_only', '1', ?)`,
    [gym, `OD Plan ${u()}`, mode]);
  for (const c of centerIds) {
    await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gym, mp.insertId, c]);
  }
  const um = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price) VALUES (?, ?, ?, 'active', CURDATE(), 29.99)`,
    [gym, memberId, mp.insertId]);
  await legacyChildQuery('INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gym, um.insertId, memberId]);
}

async function staff(gym: string, opts: { all?: boolean; centers?: number[]; status?: string; deleted?: boolean } = {}): Promise<void> {
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, first_name, last_name, email, profile, employment_status, current_status, hire_date, all_centers, deleted_at)
     VALUES (?, 'Od', 'Staff', ?, 'Front Desk', ?, 'available', '2026-01-01', ?, ${opts.deleted ? 'NOW()' : 'NULL'})`,
    [gym, `ods-${u()}@gym.test`, opts.status ?? 'active', opts.all ? 1 : 0]);
  for (const c of opts.centers ?? []) {
    await db.query('INSERT INTO staff_centers (gym_id, staff_id, center_id) VALUES (?, ?, ?)', [gym, insertId, c]);
  }
}

/** An event `daysAgo` days back (negative = future), with `present` attended and `absent` other bookings. */
async function event(gym: string, centerId: number | null, daysAgo: number, opts: {
  status?: string; present?: number; booked?: number; online?: boolean;
} = {}): Promise<void> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, title, center_id, starts_at, ends_at, status, capacity, location_type)
     VALUES (?, 'OD Event', ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY), DATE_ADD(DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY), INTERVAL 1 HOUR), ?, 20, ?)`,
    [gym, centerId, daysAgo, daysAgo, opts.status ?? 'completed', opts.online ? 'online' : 'physical']);
  for (let i = 0; i < (opts.present ?? 0) + (opts.booked ?? 0); i++) {
    const m = await member(gym);
    await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, attendance_status)
       VALUES (?, ?, ?, 'booked', ?)`,
      [gym, insertId, m, i < (opts.present ?? 0) ? 'present' : 'pending']);
  }
}

let gymA: string;
let gymB: string;
let north: number;
let south: number;

beforeAll(async () => {
  gymA = await createTestGym('OD Gym A');
  gymB = await createTestGym('OD Gym B');
  await createTestMembership(gymA, 'admin');
  await createTestMembership(gymB, 'front_desk');
  north = await center(gymA, 'North');
  south = await center(gymA, 'South');
  await center(gymA, 'Gone', 'deleted');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /organization/dashboard/summary', () => {
  it('counts members by their center access, staff by assignment, families of two or more and held events', async () => {
    // Members: all-centers (both), North only, no plan (none).
    const all = await member(gymA);
    await planFor(gymA, all, 'all_centers');
    const n1 = await member(gymA);
    await planFor(gymA, n1, 'specific_centers', [north]);
    await member(gymA);

    // Families: one of two, one solo (not a family relationship).
    const partner = await member(gymA);
    await createTestFamily(gymA, all, [partner]);
    await createTestFamily(gymA, n1);

    // Staff: all centers, South only, inactive, deleted.
    await staff(gymA, { all: true });
    await staff(gymA, { centers: [south] });
    await staff(gymA, { centers: [north], status: 'inactive' });
    await staff(gymA, { centers: [north], deleted: true });

    // Events at North: completed with 3 present, scheduled with bookings (held, 1 present),
    // plus excluded ones: cancelled, not used, future, older than 90 days, online.
    await event(gymA, north, 3, { present: 3 });
    await event(gymA, north, 5, { status: 'scheduled', present: 1, booked: 1 });
    await event(gymA, north, 4, { status: 'cancelled', present: 2 });
    await event(gymA, north, 6, { status: 'scheduled' });
    await event(gymA, north, -2, { status: 'scheduled', booked: 1 });
    await event(gymA, north, 120, { present: 5 });
    await event(gymA, null, 2, { online: true, present: 2 });

    const res = await get(gymA);
    expect(res.status).toBe(200);
    expect(res.body.window.days).toBe(90);
    expect(res.body.families).toBe(1);
    const byName = Object.fromEntries(res.body.centers.map((c: any) => [c.name, c]));
    expect(Object.keys(byName)).toEqual(['North', 'South']);
    expect(byName.North).toMatchObject({ members: 2, staff: 1, events: 2, attendees: 4, avg_attendees: 2 });
    expect(byName.South).toMatchObject({ members: 1, staff: 2, events: 0, attendees: 0, avg_attendees: null, activities: [] });
    expect(byName.North.activities).toEqual([
      { activity_type_id: null, name: null, events: 2, attendees: 4, avg_attendees: 2 },
    ]);
  });

  it('is scoped to the caller\'s gym', async () => {
    const res = await get(gymB);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ families: 0, centers: [] });
  });

  it('refuses an unauthenticated request', async () => {
    const res = await request.get(PATH).set('x-gym-id', gymA);
    expect(res.status).toBe(401);
  });

  it('refuses a role without Organization access', async () => {
    const gymC = await createTestGym('OD Gym C');
    await createTestMembership(gymC, 'member');
    const res = await get(gymC);
    expect(res.status).toBe(403);
  });
});
