import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, createTestStaffForMembership, request } from './helpers';

// #4746 — staff reminders end to end: who receives, reads, edits and closes one,
// and what Home's Today's Tasks shows on each side of the due date.

const ZONE = 'Pacific/Kiritimati'; // UTC+14: the gym's day, not UTC's, decides.
const day = (offset: number) => DateTime.utc().setZone(ZONE).plus({ days: offset }).toISODate()!;

const MANAGER = 'rem-manager';
const DESK = 'rem-desk';
const TRAINER = 'rem-trainer';
const ACCOUNTANT = 'rem-accountant';
const MEMBER = 'rem-member';

let gymId: string;
let otherGymId: string;
let deskStaffId: number;
let trainerStaffId: number;
let foreignStaffId: number;
let noLoginStaffId: number;

async function login(gym: string, userId: string, role: Parameters<typeof createTestMembership>[1], first: string): Promise<number> {
  await createTestMembership(gym, role, userId);
  const { rows } = await db.query<{ id: number }>('SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gym, userId]);
  return createTestStaffForMembership(gym, Number(rows[0].id), first, 'Test');
}

function call(userId: string, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, gym = gymId) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return body ? req.send(body) : req;
}

const base = { summary: 'Order towels', description: 'Two boxes', icon: 'bell', due_mode: 'none', recipients: [{ kind: 'self' }] };

async function create(userId: string, patch: object = {}): Promise<number> {
  const res = await call(userId, 'post', '/staff-reminders', { ...base, ...patch });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}
async function home(userId: string): Promise<any[]> {
  const res = await call(userId, 'get', '/dashboard/home');
  expect(res.status).toBe(200);
  return res.body.reminders;
}
const onHome = async (userId: string, id: number) => (await home(userId)).some((r) => r.id === id);
const inList = async (userId: string, id: number) =>
  (await call(userId, 'get', '/staff-reminders')).body.some((r: any) => r.id === id);
const statusOf = async (id: number) =>
  (await db.query<{ status: string }>('SELECT status FROM staff_reminders WHERE id = ?', [id])).rows[0].status;

beforeAll(async () => {
  gymId = await createTestGym('Reminders');
  await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', [ZONE, gymId]);
  otherGymId = await createTestGym('Reminders other');
  await login(gymId, MANAGER, 'admin', 'Marta');
  deskStaffId = await login(gymId, DESK, 'front_desk', 'Dani');
  trainerStaffId = await login(gymId, TRAINER, 'trainer_performance', 'Toni');
  await login(gymId, ACCOUNTANT, 'accountant', 'Anna');
  await createTestMembership(gymId, 'member', MEMBER);
  foreignStaffId = await login(otherGymId, MANAGER, 'admin', 'Marta');
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, first_name, last_name, email, profile, employment_status, current_status, hire_date)
     VALUES (?, 'No', 'Login', 'no-login@example.com', 'Front Desk', 'active', 'available', '2026-01-01')`, [gymId]);
  noLoginStaffId = Number(insertId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('access', () => {
  it('needs a session, and refuses a member', async () => {
    expect((await request.get('/staff-reminders')).status).toBe(401);
    expect((await call(MEMBER, 'get', '/staff-reminders')).status).toBe(403);
    expect((await call(MEMBER, 'post', '/staff-reminders', base)).status).toBe(403);
    expect(await home(MEMBER)).toEqual([]);
  });

  it('never reaches a reminder of another gym', async () => {
    const id = await create(MANAGER);
    for (const [method, path] of [['put', ''], ['post', '/done'], ['delete', '']] as const) {
      expect((await call(MANAGER, method, `/staff-reminders/${id}${path}`, base, otherGymId)).status).toBe(404);
    }
    expect((await call(MANAGER, 'get', '/staff-reminders', undefined, otherGymId)).body).toEqual([]);
    expect(await statusOf(id)).toBe('pending');
  });

  it('offers every staff role the staff with a login, by name only', async () => {
    const res = await call(ACCOUNTANT, 'get', '/staff-reminders/recipient-options');
    expect(res.status).toBe(200);
    expect(res.body.profiles).toContain('Front Desk');
    expect(res.body.staff).toContainEqual({ id: deskStaffId, name: 'Dani Test' });
    const ids = res.body.staff.map((s: any) => s.id);
    expect(ids).not.toContain(noLoginStaffId);
    expect(ids).not.toContain(foreignStaffId);
  });
});

describe('recipients', () => {
  it.each([
    ['the creator', () => [{ kind: 'self' }], [ACCOUNTANT]],
    ['one staff member', () => [{ kind: 'staff', staff_id: deskStaffId }], [DESK]],
    ['a profile and a person', () => [{ kind: 'profile', profile: 'Personal Trainer' }, { kind: 'staff', staff_id: deskStaffId }], [DESK, TRAINER]],
    ['all staff', () => [{ kind: 'all' }], [MANAGER, DESK, TRAINER, ACCOUNTANT]],
  ])('%s: only they see it on Home', async (_name, recipients, expected) => {
    const id = await create(ACCOUNTANT, { recipients: recipients() });
    for (const user of [MANAGER, DESK, TRAINER, ACCOUNTANT]) {
      expect(await onHome(user, id), user).toBe((expected as string[]).includes(user));
    }
  });

  it('a second profile of a person counts', async () => {
    await db.query("INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, 'Personal Trainer'), (?, ?, 'Nutritionist')",
      [gymId, trainerStaffId, gymId, trainerStaffId]);
    const id = await create(MANAGER, { recipients: [{ kind: 'profile', profile: 'Nutritionist' }] });
    expect(await onHome(TRAINER, id)).toBe(true);
    expect(await onHome(DESK, id)).toBe(false);
  });

  it('refuses staff of another gym or without a login', async () => {
    for (const staff_id of [foreignStaffId, noLoginStaffId]) {
      expect((await call(MANAGER, 'post', '/staff-reminders', { ...base, recipients: [{ kind: 'staff', staff_id }] })).status).toBe(400);
    }
  });
});

describe('due date on Home, in the gym zone', () => {
  it.each([
    ['before', 1, true, false],
    ['before', 0, true, true],
    ['on', 1, false, false],
    ['on', 0, true, true],
    ['on', -3, true, true],
  ] as const)('%s, date %i days from today: shown %s, warning %s', async (due_mode, offset, shown, due) => {
    const id = await create(DESK, { due_mode, due_date: day(offset) });
    const found = (await home(DESK)).find((r) => r.id === id);
    expect(!!found).toBe(shown);
    if (shown) expect(found.is_due).toBe(due);
    // The pending list shows it either way.
    expect(await inList(DESK, id)).toBe(true);
  });
});

describe('the pending list and its actions', () => {
  it('reports every field, and a Gym Manager sees reminders that are not theirs', async () => {
    const id = await create(DESK, { due_mode: 'before', due_date: day(5), recipients: [{ kind: 'self' }, { kind: 'staff', staff_id: trainerStaffId }] });
    const row = (await call(MANAGER, 'get', '/staff-reminders')).body.find((r: any) => r.id === id);
    expect(row).toMatchObject({
      summary: 'Order towels', description: 'Two boxes', icon: 'bell', due_mode: 'before', due_date: day(5), status: 'pending',
      created_by: 'Test User', is_due: false, is_mine: false, can_edit: true,
      recipients: [{ kind: 'self' }, { kind: 'staff', staff_id: trainerStaffId, name: 'Toni Test' }],
    });
    expect(row.created_at).toBeTruthy();
    expect(row).not.toHaveProperty('created_by_user_id');
    expect(await inList(ACCOUNTANT, id)).toBe(false);
  });

  it('is edited by its creator or a Gym Manager, never by a recipient', async () => {
    const id = await create(DESK, { recipients: [{ kind: 'staff', staff_id: trainerStaffId }] });
    const edit = { ...base, summary: 'Order soap', description: null, icon: null, due_mode: 'on', due_date: day(0), recipients: [{ kind: 'profile', profile: 'Accountant' }] };
    expect((await call(TRAINER, 'put', `/staff-reminders/${id}`, edit)).status).toBe(403);
    expect((await call(ACCOUNTANT, 'put', `/staff-reminders/${id}`, edit)).status).toBe(404);
    expect((await call(DESK, 'put', `/staff-reminders/${id}`, { ...edit, summary: '' })).status).toBe(400);
    const res = await call(MANAGER, 'put', `/staff-reminders/${id}`, edit);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, ...edit, is_due: true });
    expect(await onHome(TRAINER, id)).toBe(false);
    expect(await onHome(ACCOUNTANT, id)).toBe(true);
  });

  it('keeps a recipient who has lost their login when it is edited', async () => {
    const id = await create(MANAGER, { recipients: [{ kind: 'staff', staff_id: deskStaffId }] });
    const { rows } = await db.query<{ m: number }>('SELECT gym_membership_id AS m FROM staff WHERE id = ?', [deskStaffId]);
    await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [deskStaffId]);
    try {
      const res = await call(MANAGER, 'put', `/staff-reminders/${id}`, { ...base, recipients: [{ kind: 'staff', staff_id: deskStaffId }] });
      expect(res.status).toBe(200);
    } finally {
      await db.query('UPDATE staff SET gym_membership_id = ? WHERE id = ?', [rows[0].m, deskStaffId]);
    }
  });

  it.each([['done', 'post', '/done'], ['deleted', 'delete', '']] as const)('%s closes it for every recipient, once', async (status, method, path) => {
    const id = await create(MANAGER, { recipients: [{ kind: 'all' }] });
    expect((await call(TRAINER, method, `/staff-reminders/${id}${path}`)).status).toBe(204);
    expect(await statusOf(id)).toBe(status);
    expect(await onHome(DESK, id)).toBe(false);
    expect(await inList(MANAGER, id)).toBe(false);
    // A closed reminder is final: no second close, no edit.
    expect((await call(DESK, 'post', `/staff-reminders/${id}/done`)).status).toBe(404);
    expect((await call(MANAGER, 'put', `/staff-reminders/${id}`, base)).status).toBe(404);
    expect(await statusOf(id)).toBe(status);
  });

  it('is not closed by someone who neither wrote nor received it', async () => {
    const id = await create(MANAGER, { recipients: [{ kind: 'staff', staff_id: deskStaffId }] });
    expect((await call(TRAINER, 'post', `/staff-reminders/${id}/done`)).status).toBe(404);
    expect((await call(TRAINER, 'delete', `/staff-reminders/${id}`)).status).toBe(404);
    expect(await statusOf(id)).toBe('pending');
  });
});
