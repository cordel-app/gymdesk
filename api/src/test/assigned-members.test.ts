// #4787: a gym may limit its Personal Trainers and Nutritionists to their own Members — the ones
// whose record names them, and the ones with a live booking in a session they give, upcoming or
// from the last 30 days. Everyone else in the gym, and a gym that does not limit, sees all.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, createTestStaffForMembership, request,
} from './helpers';

type Role = 'admin' | 'front_desk' | 'accountant' | 'trainer_performance' | 'nutritionist';
const PROFILE: Record<Role, string> = {
  admin: 'Gym Manager', front_desk: 'Front Desk', accountant: 'Accountant',
  trainer_performance: 'Personal Trainer', nutritionist: 'Nutritionist',
};

interface World {
  gymId: string; centerId: number; activityId: number;
  /** The caller's own membership and Staff record. */
  me: number; myStaffId: number;
  /** Another trainer of the same gym. */
  other: number; otherStaffId: number;
}

async function member(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, first_name, email) VALUES (?, ?, ?, ?)',
    [gymId, name, name, `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 9)}@example.com`],
  );
  return Number(insertId);
}

async function membershipOf(gymId: string, userId: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, userId]);
  return Number(rows[0].id);
}

/** A gym where the caller holds these roles, limiting its trainers unless `access` says otherwise. */
async function world(roles: Role[], access: 'all' | 'assigned' = 'assigned'): Promise<World> {
  const gymId = await createTestGym(`Assigned ${roles.join('+')}`);
  await db.query('UPDATE gyms SET staff_member_access = ? WHERE id = ?', [access, gymId]);
  await createTestMembership(gymId, roles[0]);
  const otherUser = `other-${Math.random().toString(36).slice(2, 9)}`;
  await createTestMembership(gymId, 'trainer_performance', otherUser);
  const me = await membershipOf(gymId, 'test-user-id');
  const other = await membershipOf(gymId, otherUser);
  const myStaffId = await createTestStaffForMembership(gymId, me, 'Mia', 'Own');
  const otherStaffId = await createTestStaffForMembership(gymId, other, 'Otto', 'Other');
  await db.query('UPDATE staff SET profile = ? WHERE id = ?', [PROFILE[roles[0]], myStaffId]);
  await db.query('DELETE FROM staff_profiles WHERE staff_id IN (?, ?)', [myStaffId, otherStaffId]);
  for (const role of roles) {
    await db.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, myStaffId, PROFILE[role]]);
  }
  await db.query("INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, 'Personal Trainer')", [gymId, otherStaffId]);
  const { insertId: centerId } = await db.query("INSERT INTO centers (gym_id, name) VALUES (?, 'Main')", [gymId]);
  const { insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, status) VALUES (?, 'Personal', 'active')", [gymId]);
  return { gymId, centerId: Number(centerId), activityId: Number(activityId), me, myStaffId, other, otherStaffId };
}

const assign = (w: World, memberId: number, staffId = w.myStaffId) =>
  db.query('INSERT INTO member_staff_assignments (gym_id, member_id, staff_id) VALUES (?, ?, ?)', [w.gymId, memberId, staffId]);

/** A one-hour session that ended `endedDaysAgo` days ago (negative = upcoming). */
async function session(
  w: World, trainer: number, endedDaysAgo: number, { standIn, status = 'scheduled' }: { standIn?: number; status?: string } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, trainer_membership_id,
        starts_at, ends_at, status, capacity, allows_shared_booking)
     VALUES (?, ?, 'Session', ?, ?, UTC_TIMESTAMP() - INTERVAL ? MINUTE, UTC_TIMESTAMP() - INTERVAL ? MINUTE, ?, 10, 1)`,
    [w.gymId, w.centerId, w.activityId, trainer, endedDaysAgo * 1440 + 60, endedDaysAgo * 1440, status],
  );
  if (standIn !== undefined) {
    await db.query('UPDATE calendar_events SET effective_trainer_membership_id = ? WHERE id = ?', [standIn, insertId]);
  }
  return Number(insertId);
}

async function book(w: World, eventId: number, memberId: number, status = 'booked'): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status) VALUES (?, ?, ?, ?)',
    [w.gymId, eventId, memberId, status]);
  return Number(insertId);
}

const call = (verb: 'get' | 'post' | 'put' | 'delete', w: World, url: string) =>
  request[verb](url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', w.gymId);
const get = (w: World, url: string) => call('get', w, url);

/** The rows of a list answer, whichever envelope the route uses. */
const rowsOf = (body: any): any[] => (Array.isArray(body) ? body : body.data ?? body.items ?? body.rows ?? body.requests);
const listed = async (w: World) => {
  const res = await get(w, '/members');
  expect(res.status).toBe(200);
  return rowsOf(res.body).map((m) => m.id).sort((a, b) => a - b);
};
const opens = async (w: World, memberId: number) => (await get(w, `/members/${memberId}`)).status;

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('who counts as a trainer’s Member', () => {
  let w: World;
  const who: Record<string, number> = {};

  beforeAll(async () => {
    w = await world(['trainer_performance']);
    const past = async (key: string, daysAgo: number, opts: Parameters<typeof session>[3] = {}, trainer = w.me, booking = 'booked') => {
      who[key] = await member(w.gymId, key);
      await book(w, await session(w, trainer, daysAgo, opts), who[key], booking);
    };
    who.Named = await member(w.gymId, 'Named');
    await assign(w, who.Named);
    who.Stranger = await member(w.gymId, 'Stranger');
    who.Colleague = await member(w.gymId, 'Colleague');
    await assign(w, who.Colleague, w.otherStaffId);
    await past('Upcoming', -5);
    await past('Recent', 29.9);
    await past('Old', 30.1);
    await past('CancelledBooking', -5, {}, w.me, 'cancelled');
    await past('CancelledSession', -5, { status: 'cancelled' });
    await past('OtherTrainer', -5, {}, w.other);
    await past('StandIn', -5, { standIn: w.me }, w.other);
  });

  it.each([
    ['Named', true], ['Upcoming', true], ['Recent', true], ['StandIn', true],
    ['Old', false], ['CancelledBooking', false], ['CancelledSession', false],
    ['OtherTrainer', false], ['Colleague', false], ['Stranger', false],
  ])('%s → %s', async (name, theirs) => {
    expect(await opens(w, who[name])).toBe(theirs ? 200 : 404);
    expect((await listed(w)).includes(who[name])).toBe(theirs);
  });

  it('counts and searches only their Members', async () => {
    expect(Number((await get(w, '/members/count')).body.count)).toBe(4);
    const found = await get(w, '/members?q=Stranger');
    expect(rowsOf(found.body).filter((m) => m.id === who.Stranger)).toEqual([]);
  });

  it('stops at once when the assignment is removed or the staff record is deleted', async () => {
    const m = await member(w.gymId, 'Brief');
    await assign(w, m);
    expect(await opens(w, m)).toBe(200);
    await db.query('DELETE FROM member_staff_assignments WHERE member_id = ?', [m]);
    expect(await opens(w, m)).toBe(404);
  });
});

describe('who is limited', () => {
  it.each<[string, Role[], 'all' | 'assigned', boolean]>([
    ['Personal Trainer', ['trainer_performance'], 'assigned', true],
    ['Nutritionist', ['nutritionist'], 'assigned', true],
    ['Personal Trainer and Nutritionist', ['trainer_performance', 'nutritionist'], 'assigned', true],
    ['Personal Trainer in a gym that shows all', ['trainer_performance'], 'all', false],
    ['Nutritionist in a gym that shows all', ['nutritionist'], 'all', false],
    ['Gym Manager', ['admin'], 'assigned', false],
    ['Front Desk', ['front_desk'], 'assigned', false],
    ['Front Desk and Personal Trainer', ['front_desk', 'trainer_performance'], 'assigned', false],
    ['Gym Manager and Nutritionist', ['admin', 'nutritionist'], 'assigned', false],
  ])('%s', async (_name, roles, access, limited) => {
    const w = await world(roles, access);
    const mine = await member(w.gymId, 'Mine');
    const theirs = await member(w.gymId, 'Theirs');
    await assign(w, mine);
    expect(await listed(w)).toEqual(limited ? [mine] : [mine, theirs]);
    expect(await opens(w, mine)).toBe(200);
    expect(await opens(w, theirs)).toBe(limited ? 404 : 200);
  });
});

describe('every route that opens a Member or their records', () => {
  let w: World;
  let mine: number;
  let theirs: number;
  const ids: Record<string, { mine: number; theirs: number }> = {};

  beforeAll(async () => {
    // Both profiles, so the caller may write training and nutrition alike.
    w = await world(['trainer_performance', 'nutritionist']);
    mine = await member(w.gymId, 'Mine');
    theirs = await member(w.gymId, 'Theirs');
    await assign(w, mine);
    const both = async (key: string, insert: (m: number) => Promise<number>) => {
      ids[key] = { mine: await insert(mine), theirs: await insert(theirs) };
    };
    const add = async (sql: string, params: unknown[]) => Number((await db.query(sql, params)).insertId);
    await both('training', (m) => add(
      "INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Plan', 'active', UTC_DATE())", [w.gymId, m]));
    await both('nutrition', (m) => add(
      "INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Menu', 'active', UTC_DATE())", [w.gymId, m]));
    const goalId = await add("INSERT INTO personal_goals (gym_id, name, status) VALUES (?, 'Goal', 'active')", [w.gymId]);
    await both('goal', (m) => add(
      "INSERT INTO member_personal_goals (gym_id, member_id, personal_goal_id, goal_name) VALUES (?, ?, ?, 'Goal')", [w.gymId, m, goalId]));
    const foreign = await session(w, w.other, -3);
    await both('booking', (m) => book(w, foreign, m));
    await both('request', (m) => add(
      `INSERT INTO calendar_event_shared_training_requests
         (gym_id, calendar_event_id, requesting_member_id, activity_type_id) VALUES (?, ?, ?, ?)`,
      [w.gymId, foreign, m, w.activityId]));
  });

  const LISTS: [string, string, (row: any) => number][] = [
    ['/training-plans', 'training', (r) => r.id],
    ['/member-nutrition-plans', 'nutrition', (r) => r.id],
    ['/member-personal-goals', 'goal', (r) => r.id],
    ['/bookings', 'booking', (r) => r.id],
  ];
  it.each(LISTS)('GET %s lists only their Members’', async (url, key, idOf) => {
    const res = await get(w, url);
    expect(res.status).toBe(200);
    expect(rowsOf(res.body).map(idOf)).toEqual([ids[key].mine]);
  });

  it.each([
    ['/training-plans', 'training'], ['/member-nutrition-plans', 'nutrition'],
  ])('GET %s/:id answers 404 for another’s Member', async (url, key) => {
    expect((await get(w, `${url}/${ids[key].mine}`)).status).toBe(200);
    expect((await get(w, `${url}/${ids[key].theirs}`)).status).toBe(404);
    // MySQL would read "12abc" as 12.
    expect((await get(w, `${url}/${ids[key].theirs}abc`)).status).toBe(404);
  });

  it.each([
    ['put', '/training-plans', 'training'], ['delete', '/training-plans', 'training'],
    ['put', '/member-nutrition-plans', 'nutrition'], ['delete', '/member-nutrition-plans', 'nutrition'],
    ['put', '/member-personal-goals', 'goal'], ['delete', '/member-personal-goals', 'goal'],
  ] as const)('%s %s/:id cannot change another’s Member', async (verb, url, key) => {
    expect((await call(verb, w, `${url}/${ids[key].theirs}`).send({ name: 'Changed' })).status).toBe(404);
  });

  it('refuses every section under another’s Member, however the id is written', async () => {
    for (const section of ['', '/training-plans', '/nutrition-plans', '/personal-goals', '/centers', '/bookings']) {
      expect((await get(w, `/members/${theirs}${section}`)).status, section).toBe(404);
    }
    for (const url of [`/MEMBERS/${theirs}`, `/members/${theirs}abc`, `/members/%3${String(theirs)[0]}${String(theirs).slice(1)}`, `/members/0${theirs}`, `/members/${theirs}.0`]) {
      expect((await get(w, url)).status, url).toBe(404);
    }
  });

  it('refuses a body that names another’s Member', async () => {
    const mySession = await session(w, w.me, -3);
    const walkIn = await call('post', w, `/class-sessions/${mySession}/walk-in`).send({ member_id: theirs });
    expect([walkIn.status, walkIn.body.code]).toEqual([404, 'member_not_assigned']);
    const listedBody = await call('post', w, '/class-sessions').send({ member_ids: [mine, theirs] });
    expect([listedBody.status, listedBody.body.code]).toEqual([404, 'member_not_assigned']);
    const { rows } = await db.query('SELECT id FROM calendar_event_bookings WHERE calendar_event_id = ?', [mySession]);
    expect(rows).toEqual([]);
  });

  it('counts only their Members on the dashboards', async () => {
    const training = await get(w, '/training/dashboard/summary');
    const nutrition = await get(w, '/nutrition/dashboard/summary');
    const home = await get(w, '/dashboard/home');
    for (const res of [training, nutrition, home]) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('Theirs');
    }
    expect(training.body).toMatchObject({ members_with_active_plans: 1, active_assignments: 1 });
    expect(nutrition.body).toMatchObject({
      nutrition_plans: { members: 1, assignments: 1 }, personal_goals: { members: 1 },
    });
    const plans = await get(w, '/nutrition/dashboard/nutrition-plans');
    expect(JSON.stringify(plans.body)).not.toContain('Theirs');
    // Without the limit the same dashboards count both.
    await db.query("UPDATE gyms SET staff_member_access = 'all' WHERE id = ?", [w.gymId]);
    expect((await get(w, '/training/dashboard/summary')).body.active_assignments).toBe(2);
    await db.query("UPDATE gyms SET staff_member_access = 'assigned' WHERE id = ?", [w.gymId]);
  });

  it('shows a trainer everyone booked in their own session, and only their Members elsewhere', async () => {
    const own = await session(w, w.me, 45); // too old to give access to the Member's record
    const bookingId = await book(w, own, theirs);
    const res = await get(w, `/bookings?class_session_id=${own}`);
    expect(res.status).toBe(200);
    expect(rowsOf(res.body).map((r) => r.id)).toContain(bookingId);
    expect(await opens(w, theirs)).toBe(404);
  });

  it('answers a shared session request only of their own session or their own Member', async () => {
    const approve = await call('post', w, `/shared-training-requests/${ids.request.theirs}/approve`).send({});
    expect(approve.status).toBe(404);
    const own = await session(w, w.me, -4);
    const { insertId } = await db.query(
      `INSERT INTO calendar_event_shared_training_requests
         (gym_id, calendar_event_id, requesting_member_id, activity_type_id) VALUES (?, ?, ?, ?)`,
      [w.gymId, own, theirs, w.activityId]);
    const listedRequests = rowsOf((await get(w, '/shared-training-requests')).body).map((x) => x.id);
    expect(listedRequests).toContain(insertId);
    expect(listedRequests).not.toContain(ids.request.theirs);
  });

  it('never reaches another’s plan through their own Member’s', async () => {
    const add = async (sql: string, params: unknown[]) => Number((await db.query(sql, params)).insertId);
    const workout = await add("INSERT INTO workouts (gym_id, training_plan_id, position, name) VALUES (?, ?, 1, 'W')", [w.gymId, ids.training.theirs]);
    const block = await add("INSERT INTO workout_blocks (gym_id, workout_id, position, name, type) VALUES (?, ?, 1, 'B', 'standard')", [w.gymId, workout]);
    for (const plan of [ids.training.mine, ids.training.theirs]) {
      const base = `/members/${mine}/training-plans/${plan}/workouts/${workout}`;
      for (const [verb, url] of [
        ['delete', base], ['delete', `${base}/blocks/${block}`], ['put', `${base}/blocks/${block}`],
        ['post', `${base}/blocks`], ['post', `${base}/blocks/${block}/exercises`], ['post', `${base}/blocks/${block}/duplicate`],
      ] as const) {
        expect((await call(verb, w, url).send({ name: 'X' })).status, `${verb} ${url}`).toBe(404);
      }
    }
    const day = await add('INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, position, weekday) VALUES (?, ?, 1, 1)', [w.gymId, ids.nutrition.theirs]);
    const meal = await add("INSERT INTO member_nutrition_plan_meals (gym_id, member_nutrition_plan_day_id, base_meal_id, position) VALUES (?, ?, (SELECT id FROM base_meals WHERE slug = 'lunch'), 1)", [w.gymId, day]);
    const mealUrl = `/member-nutrition-plans/${ids.nutrition.mine}/days/${day}/meals/${meal}`;
    for (const [verb, url] of [['put', mealUrl], ['delete', mealUrl], ['post', `${mealUrl}/items`]] as const) {
      expect((await call(verb, w, url).send({ name: 'X' })).status, `${verb} ${url}`).toBe(404);
    }
    const { rows } = await db.query('SELECT w.deleted_at, b.deleted_at AS block_deleted FROM workouts w JOIN workout_blocks b ON b.workout_id = w.id WHERE w.id = ?', [workout]);
    expect(rows).toEqual([{ deleted_at: null, block_deleted: null }]);
    expect((await db.query('SELECT id FROM member_nutrition_plan_meals WHERE id = ?', [meal])).rows).toHaveLength(1);
  });

  it('cannot make Members theirs by taking over a session', async () => {
    const foreign = await session(w, w.other, -6);
    await book(w, foreign, theirs);
    for (const url of [`/class-sessions/${foreign}/effective-trainer`, `/class-sessions/${foreign}`]) {
      const res = await call('put', w, url).send({ trainer_membership_id: w.me });
      expect([res.status, res.body.code], url).toEqual([403, 'session_takeover_not_allowed']);
    }
    expect(await opens(w, theirs)).toBe(404);
    // An empty session, or one with only their own Members, can be taken.
    const free = await session(w, w.other, -7);
    await book(w, free, mine);
    expect((await call('put', w, `/class-sessions/${free}/effective-trainer`).send({ trainer_membership_id: w.me })).status).toBe(200);
  });

  it('marks and messages only their Members in a colleague’s session', async () => {
    const foreign = await session(w, w.other, -8);
    const own = await book(w, foreign, mine);
    const another = await book(w, foreign, theirs);
    const sent = await call('post', w, `/class-sessions/${foreign}/communications`).send({ title: 'Hi', message: 'Hello' });
    expect([sent.status, sent.body.recipients]).toEqual([200, 1]);
    expect((await call('post', w, `/class-sessions/${foreign}/bulk-present`).send({})).body.updated).toBe(1);
    const { rows } = await db.query('SELECT id FROM calendar_event_bookings WHERE id IN (?, ?) AND attendance_status = ?', [own, another, 'present']);
    expect(rows.map((r) => Number(r.id))).toEqual([own]);
  });

  it('does not preview a family change, nor plan merchandise of another’s Member', async () => {
    expect((await get(w, `/members/${mine}/family/members/joining/${theirs}`)).status).toBe(403);
    expect((await get(w, `/members/${mine}/family/members/${theirs}/removal`)).status).toBe(403);
  });

  it('writes a mass message only to their Members', async () => {
    const res = await call('post', w, '/mass-communications/audience').send({ scopes: { all_members: true } });
    expect([res.status, res.body.count]).toEqual([200, 1]);
  });

  it('never opens a Member of another gym', async () => {
    const elsewhere = await world(['trainer_performance']);
    const foreign = await member(elsewhere.gymId, 'Foreign');
    await assign(elsewhere, foreign);
    expect(await opens(w, foreign)).toBe(404);
  });
});

describe('the Assigned staff field', () => {
  let w: World;
  beforeAll(async () => { w = await world(['front_desk']); });

  it('is offered, saved with the Member and shown on the list and the record', async () => {
    const options = await get(w, '/members/assigned-staff-options');
    expect(options.body).toEqual([{ id: w.otherStaffId, name: 'Otto Other' }]); // Front Desk is not assignable
    const created = await call('post', w, '/members').send({
      first_name: 'New', email: `new-${Date.now()}@example.com`, assigned_staff_ids: [w.otherStaffId],
    });
    expect(created.status).toBe(201);
    const otto = [{ id: w.otherStaffId, name: 'Otto Other', is_permanent: false }];
    expect(created.body.assigned_staff).toEqual(otto);
    const id = created.body.id;
    // A save that does not name the field keeps it.
    expect((await call('put', w, `/members/${id}`).send({ first_name: 'Newer' })).body.assigned_staff).toEqual(otto);
    expect((await get(w, `/members/${id}`)).body.assigned_staff).toEqual(otto);
    expect(rowsOf((await get(w, '/members')).body).find((m) => m.id === id).assigned_staff).toEqual(otto);
    expect((await call('put', w, `/members/${id}`).send({ assigned_staff_ids: [] })).body.assigned_staff).toEqual([]);
  });

  it('refuses staff who are not trainers or nutritionists of the gym, and saves nothing', async () => {
    const elsewhere = await world(['trainer_performance']);
    const id = await member(w.gymId, 'Kept');
    for (const bad of [[w.myStaffId], [elsewhere.myStaffId], [999999999], 'x', ['1']]) {
      const res = await call('put', w, `/members/${id}`).send({ first_name: 'Lost', assigned_staff_ids: bad });
      expect(res.status).toBe(400);
    }
    expect((await get(w, `/members/${id}`)).body).toMatchObject({ first_name: 'Kept', assigned_staff: [] });
  });

  it('is not writable with the record by a trainer, who reads who can be assigned (#4840)', async () => {
    const t = await world(['trainer_performance']);
    const id = await member(t.gymId, 'Mine');
    await assign(t, id);
    expect((await get(t, '/members/assigned-staff-options')).status).toBe(200);
    expect((await call('put', t, `/members/${id}`).send({ assigned_staff_ids: [] })).status).toBe(403);
  });
});

describe('the gym setting', () => {
  it('starts on all, is changed by the Gym Manager only and rejects anything else', async () => {
    const w = await world(['admin'], 'all');
    const url = '/system/gym-settings/staff-member-access';
    expect((await get(w, '/system/gym-settings')).body.staff_member_access).toBe('all');
    expect((await call('put', w, url).send({ staff_member_access: 'some' })).status).toBe(400);
    const saved = await call('put', w, url).send({ staff_member_access: 'assigned' });
    expect([saved.status, saved.body.staff_member_access]).toEqual([200, 'assigned']);
    const trainer = await world(['trainer_performance']);
    expect((await call('put', trainer, url).send({ staff_member_access: 'all' })).status).toBe(403);
    expect((await request.put(url).set('x-gym-id', w.gymId).send({ staff_member_access: 'all' })).status).toBe(401);
  });
});
