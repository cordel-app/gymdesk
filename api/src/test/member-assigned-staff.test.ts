// #4840: the assignments of staff to Members — created from the Member profile by any staff member,
// removed and marked Permanent by those who write Members, audited, and shown in two views.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, createTestStaffForMembership, request,
} from './helpers';

const PROFILE = {
  admin: 'Gym Manager', front_desk: 'Front Desk', accountant: 'Accountant',
  trainer_performance: 'Personal Trainer', nutritionist: 'Nutritionist',
} as const;
type Role = keyof typeof PROFILE;
interface World { gymId: string; myStaffId: number; me: number; ana: number; anaMembership: number; ben: number }

const add = async (sql: string, params: unknown[]) => Number((await db.query(sql, params)).insertId);

async function staffOf(gymId: string, role: Role, user: string, first: string): Promise<[number, number]> {
  await createTestMembership(gymId, role, user);
  const { rows } = await db.query<{ id: number }>('SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, user]);
  const membership = Number(rows[0].id);
  const id = await createTestStaffForMembership(gymId, membership, first, 'Coach');
  await db.query('UPDATE staff SET profile = ? WHERE id = ?', [PROFILE[role], id]);
  await db.query('DELETE FROM staff_profiles WHERE staff_id = ?', [id]);
  await db.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, id, PROFILE[role]]);
  return [id, membership];
}

/** A gym that limits its trainers, where the caller holds `role` beside two trainers, Ana and Ben. */
async function world(role: Role, access: 'all' | 'assigned' = 'assigned'): Promise<World> {
  const gymId = await createTestGym(`Assigned staff ${role}`);
  await db.query('UPDATE gyms SET staff_member_access = ? WHERE id = ?', [access, gymId]);
  const [myStaffId, me] = await staffOf(gymId, role, 'test-user-id', 'Me');
  const [ana, anaMembership] = await staffOf(gymId, 'trainer_performance', `ana-${gymId}`, 'Ana');
  const [ben] = await staffOf(gymId, 'nutritionist', `ben-${gymId}`, 'Ben');
  return { gymId, myStaffId, me, ana, anaMembership, ben };
}

const member = (gymId: string, name: string) => add(
  'INSERT INTO members (gym_id, name, first_name, email) VALUES (?, ?, ?, ?)',
  [gymId, name, name, `${name}-${Math.random().toString(36).slice(2)}@example.com`.toLowerCase()]);

/** A booking in a session `trainer` gave, ended `daysAgo` days ago (negative = upcoming). */
async function session(gymId: string, trainer: number, memberId: number, daysAgo: number): Promise<number> {
  const centerId = await add('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `Center ${memberId}`]);
  const activityId = await add("INSERT INTO activity_types (gym_id, name, status) VALUES (?, ?, 'active')", [gymId, `Personal ${memberId}`]);
  const eventId = await add(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, trainer_membership_id, starts_at, ends_at, status, capacity)
     VALUES (?, ?, 'Session', ?, ?, UTC_TIMESTAMP() - INTERVAL ? MINUTE, UTC_TIMESTAMP() - INTERVAL ? MINUTE, 'scheduled', 10)`,
    [gymId, centerId, activityId, trainer, daysAgo * 1440 + 60, daysAgo * 1440]);
  await db.query("INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status) VALUES (?, ?, ?, 'booked')", [gymId, eventId, memberId]);
  return eventId;
}

const call = (verb: 'get' | 'post' | 'put' | 'delete', w: World, url: string) =>
  request[verb](url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', w.gymId);
const relation = (id: number, name: string, over: object = {}) =>
  ({ id, name, is_permanent: false, assigned: true, from_sessions: false, ...over });
const audits = async (w: World, memberId: number) => (await db.query<any>(
  `SELECT action, actor_user_id, entity_name, previous_values, new_values, created_at FROM audit_logs
    WHERE gym_id = ? AND entity_type = 'member' AND entity_id = ? AND action LIKE 'staff\\_%' ORDER BY id`,
  [w.gymId, String(memberId)])).rows;
const json = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('managing the staff of a Member', () => {
  let w: World;
  beforeAll(async () => { w = await world('front_desk'); });

  it('assigns, marks Permanent, unmarks and removes, each with its audit record', async () => {
    const m = await member(w.gymId, 'Mara');
    const url = `/members/${m}/assigned-staff`;
    const created = await call('post', w, url).send({ staff_id: w.ana });
    expect([created.status, created.body.items]).toEqual([201, [relation(w.ana, 'Ana Coach')]]);
    const marked = await call('put', w, `${url}/${w.ana}`).send({ is_permanent: true });
    expect([marked.status, marked.body.items]).toEqual([200, [relation(w.ana, 'Ana Coach', { is_permanent: true })]]);
    // Marking it again changes nothing, so it leaves no record.
    expect((await call('put', w, `${url}/${w.ana}`).send({ is_permanent: true })).status).toBe(200);
    expect((await call('get', w, `/members/${m}`)).body.assigned_staff).toEqual([{ id: w.ana, name: 'Ana Coach', is_permanent: true }]);
    expect((await call('put', w, `${url}/${w.ana}`).send({ is_permanent: false })).body.items[0].is_permanent).toBe(false);
    await call('put', w, `${url}/${w.ana}`).send({ is_permanent: true });
    const removed = await call('delete', w, `${url}/${w.ana}`); // a Permanent one, by hand
    expect([removed.status, removed.body.items]).toEqual([200, []]);

    const rows = await audits(w, m);
    const staff = { id: w.ana, name: 'Ana Coach' };
    expect(rows.map((r) => [r.action, json(r.previous_values), json(r.new_values)])).toEqual([
      ['staff_assigned', null, { staff, is_permanent: false }],
      ['staff_assignment_permanent', { staff, is_permanent: false }, { staff, is_permanent: true }],
      ['staff_assignment_not_permanent', { staff, is_permanent: true }, { staff, is_permanent: false }],
      ['staff_assignment_permanent', { staff, is_permanent: false }, { staff, is_permanent: true }],
      ['staff_unassigned', { staff, is_permanent: true }, null],
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({ actor_user_id: 'test-user-id', entity_name: 'Mara' });
      expect(r.created_at).toBeTruthy();
    }
  });

  it('refuses a second assignment, staff who cannot be assigned, and what is not assigned', async () => {
    const m = await member(w.gymId, 'Nora');
    const url = `/members/${m}/assigned-staff`;
    await call('post', w, url).send({ staff_id: w.ana });
    expect((await call('post', w, url).send({ staff_id: w.ana })).body.code).toBe('staff_already_assigned');
    const elsewhere = await world('front_desk');
    for (const staff_id of [w.myStaffId, elsewhere.ana, 999999999]) {
      const res = await call('post', w, url).send({ staff_id });
      expect([res.status, res.body.code]).toEqual([400, 'staff_not_assignable']);
    }
    expect((await call('post', w, url).send({ staff_id: 'x' })).status).toBe(400);
    expect((await call('put', w, `${url}/${w.ana}`).send({ is_permanent: 'yes' })).status).toBe(400);
    expect((await call('put', w, `${url}/${w.ben}`).send({ is_permanent: true })).status).toBe(404);
    expect((await call('delete', w, `${url}/${w.ben}`)).status).toBe(404);
    expect(await audits(w, m)).toHaveLength(1);
  });

  it('saves the Member form with an audit per change, keeping the Permanent mark of who stays', async () => {
    const m = await member(w.gymId, 'Olga');
    await call('post', w, `/members/${m}/assigned-staff`).send({ staff_id: w.ana, is_permanent: true });
    const saved = await call('put', w, `/members/${m}`).send({ assigned_staff_ids: [w.ana, w.ben] });
    expect(saved.body.assigned_staff).toEqual([
      { id: w.ana, name: 'Ana Coach', is_permanent: true }, { id: w.ben, name: 'Ben Coach', is_permanent: false },
    ]);
    await call('put', w, `/members/${m}`).send({ assigned_staff_ids: [w.ana] });
    expect((await audits(w, m)).map((r) => r.action)).toEqual(['staff_assigned', 'staff_assigned', 'staff_unassigned']);
    const created = await call('post', w, '/members').send({ first_name: 'Pia', email: `pia-${Date.now()}@example.com`, assigned_staff_ids: [w.ben] });
    expect((await audits(w, created.body.id)).map((r) => [r.action, r.entity_name])).toEqual([['staff_assigned', 'Pia']]);
  });

  it('a save drops the assignment of a deleted staff member, unless it is Permanent', async () => {
    const own = await world('front_desk');
    const m = await member(own.gymId, 'Rita');
    await call('post', own, `/members/${m}/assigned-staff`).send({ staff_id: own.ana, is_permanent: true });
    await call('post', own, `/members/${m}/assigned-staff`).send({ staff_id: own.ben });
    await db.query('UPDATE staff SET deleted_at = UTC_TIMESTAMP() WHERE id IN (?, ?)', [own.ana, own.ben]);
    expect((await call('put', own, `/members/${m}`).send({ assigned_staff_ids: [] })).status).toBe(200);
    await db.query('UPDATE staff SET deleted_at = NULL WHERE id IN (?, ?)', [own.ana, own.ben]);
    expect((await call('get', own, `/members/${m}/assigned-staff`)).body.items.map((s: any) => s.id)).toEqual([own.ana]);
  });
});

describe('who may do it', () => {
  it('a trainer assigns to a Member they open, and neither removes nor marks', async () => {
    const w = await world('trainer_performance');
    const mine = await member(w.gymId, 'Mine');
    const theirs = await member(w.gymId, 'Theirs');
    await session(w.gymId, w.me, mine, -2);
    const url = `/members/${mine}/assigned-staff`;
    expect((await call('post', w, url).send({ staff_id: w.ana })).status).toBe(201);
    expect((await audits(w, mine)).map((r) => [r.action, r.actor_user_id])).toEqual([['staff_assigned', 'test-user-id']]);
    expect((await call('post', w, url).send({ staff_id: w.ben, is_permanent: true })).status).toBe(403);
    expect((await call('put', w, `${url}/${w.ana}`).send({ is_permanent: true })).status).toBe(403);
    expect((await call('delete', w, `${url}/${w.ana}`)).status).toBe(403);
    expect((await call('post', w, `/members/${theirs}/assigned-staff`).send({ staff_id: w.myStaffId })).status).toBe(404);
    expect((await call('get', w, `/members/${theirs}/assigned-staff`)).status).toBe(404);
    // Both views show them their own Members only.
    expect((await call('get', w, '/members/assigned-staff')).body.items.map((i: any) => i.name)).toEqual(['Mine']);
    await db.query('INSERT INTO member_staff_assignments (gym_id, member_id, staff_id) VALUES (?, ?, ?)', [w.gymId, theirs, w.ana]);
    for (const query of ['', `?staff_id=${w.ana}`]) {
      const view = JSON.stringify((await call('get', w, `/staff/assigned-members${query}`)).body);
      expect(view).toContain('Mine');
      expect(view).not.toContain('Theirs');
    }
  });

  it('refuses a role without Members, and nobody signed in', async () => {
    const w = await world('accountant');
    const m = await member(w.gymId, 'Closed');
    for (const url of ['/members/assigned-staff', '/staff/assigned-members', `/members/${m}/assigned-staff`]) {
      expect((await call('get', w, url)).status, url).toBe(403);
      expect((await request.get(url).set('x-gym-id', w.gymId)).status, url).toBe(401);
    }
    expect((await call('post', w, `/members/${m}/assigned-staff`).send({ staff_id: w.ana })).status).toBe(403);
  });

  it('keeps each gym apart', async () => {
    const w = await world('admin');
    const other = await world('admin');
    const m = await member(other.gymId, 'Foreign');
    await call('post', other, `/members/${m}/assigned-staff`).send({ staff_id: other.ana });
    const url = `/members/${m}/assigned-staff`;
    expect((await call('get', w, url)).status).toBe(404);
    expect((await call('post', w, url).send({ staff_id: w.ana })).status).toBe(404);
    expect((await call('put', w, `${url}/${other.ana}`).send({ is_permanent: true })).status).toBe(404);
    expect((await call('delete', w, `${url}/${other.ana}`)).status).toBe(404);
    for (const view of ['/members/assigned-staff', '/staff/assigned-members', `/staff/assigned-members?staff_id=${other.ana}`]) {
      expect(JSON.stringify((await call('get', w, view)).body)).not.toContain('Foreign');
    }
  });
});

describe('the automatic relation from sessions, and Permanent', () => {
  it('ends by itself 30 days after the session, except when it was made Permanent', async () => {
    const w = await world('admin');
    const kept = await member(w.gymId, 'Kept');
    const left = await member(w.gymId, 'Left');
    const events = [await session(w.gymId, w.anaMembership, kept, 5), await session(w.gymId, w.anaMembership, left, 5)];
    const staff = async (m: number) => (await call('get', w, `/members/${m}/assigned-staff`)).body.items;
    expect(await staff(left)).toEqual([relation(w.ana, 'Ana Coach', { assigned: false, from_sessions: true })]);
    // It has no assignment to remove; making it Permanent creates one.
    expect((await call('delete', w, `/members/${left}/assigned-staff/${w.ana}`)).status).toBe(404);
    const made = await call('post', w, `/members/${kept}/assigned-staff`).send({ staff_id: w.ana, is_permanent: true });
    expect(made.body.items).toEqual([relation(w.ana, 'Ana Coach', { is_permanent: true, from_sessions: true })]);

    await db.query('UPDATE calendar_events SET starts_at = starts_at - INTERVAL 40 DAY, ends_at = ends_at - INTERVAL 40 DAY WHERE id IN (?, ?)', events);
    expect(await staff(kept)).toEqual([relation(w.ana, 'Ana Coach', { is_permanent: true })]);
    expect(await staff(left)).toEqual([]);
  });
});

describe('the two views', () => {
  it('show the same relations from both sides, follow every change and outlive the setting', async () => {
    const w = await world('admin');
    const a = await member(w.gymId, 'Alba');
    const b = await member(w.gymId, 'Bruno');
    await call('post', w, `/members/${a}/assigned-staff`).send({ staff_id: w.ana, is_permanent: true });
    await session(w.gymId, w.anaMembership, b, -1);
    const members = async () => (await call('get', w, '/members/assigned-staff')).body.items;
    const staff = async () => (await call('get', w, '/staff/assigned-members')).body.items;
    const permanent = { is_permanent: true };
    const auto = { assigned: false, from_sessions: true };
    const before = [
      { id: a, name: 'Alba', staff: [relation(w.ana, 'Ana Coach', permanent)] },
      { id: b, name: 'Bruno', staff: [relation(w.ana, 'Ana Coach', auto)] },
    ];
    expect(await members()).toEqual(before);
    expect(await staff()).toEqual([
      { id: w.ana, name: 'Ana Coach', members: [relation(a, 'Alba', permanent), relation(b, 'Bruno', auto)] },
      { id: w.ben, name: 'Ben Coach', members: [] },
    ]);
    // One staff member, for their card: nobody when no Member can be assigned to them.
    const one = async (id: unknown) => call('get', w, `/staff/assigned-members?staff_id=${id}`);
    expect((await one(w.ana)).body.items).toEqual((await staff()).slice(0, 1));
    expect((await one(w.ben)).body.items).toEqual([{ id: w.ben, name: 'Ben Coach', members: [] }]);
    expect((await one(w.myStaffId)).body.items).toEqual([]);
    expect((await one('x')).status).toBe(400);
    // All Members and back: nothing is lost.
    for (const staff_member_access of ['all', 'assigned']) {
      expect((await call('put', w, '/system/gym-settings/staff-member-access').send({ staff_member_access })).status).toBe(200);
      expect(await members()).toEqual(before);
      // What the Admin shows the two tabs from: the gym it holds, and their flags.
      const gyms = (await request.get('/gyms').set('Authorization', TEST_AUTH_HEADER)).body;
      expect(gyms.find((g: any) => g.id === w.gymId).staff_member_access).toBe(staff_member_access);
      expect((await call('get', w, '/feature-flags')).body).toMatchObject({
        'membership.members.assigned_staff': true, 'organization.staff.assigned_members': true,
      });
    }
    await call('delete', w, `/members/${a}/assigned-staff/${w.ana}`);
    expect((await members())[0].staff).toEqual([]);
    expect((await staff())[0].members.map((m: any) => m.name)).toEqual(['Bruno']);
  });
});
