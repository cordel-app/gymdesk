// Tests for member-personal-goals.ts router (#948 §4 — Assigned Personal Goals)

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { importBasePersonalGoals } from '../api/gym-default-personal-goals';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, allocateTestBaseGoalId, deleteTestSystemPersonalGoals
} from './helpers';

const PATH = '/member-personal-goals';

/** Unique per run, so a re-run against the same database cannot collide. */
const RUN = `${Date.now()}`;

let gymId: string;
let otherGymId: string;
let frontDeskGymId: string;
let trainerGymId: string;

let memberId: number;
let otherMemberId: number;
let otherGymMemberId: number;
let trainerMemberId: number;

/** This gym's own catalogue row, and one of migration 206's System seeds. */
let gymGoalId: number;
let secondGymGoalId: number;
let systemGoalId: number;
/** #4088 — the gym's imported copy of the Weight Loss System goal. */
let importedGoalId: number;
let otherGymGoalId: number;
let trainerGymGoalId: number;

async function createMember(gym: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `${name.replace(/\s+/g, '.').toLowerCase()}.${RUN}@example.com`],
  );
  return insertId as number;
}

async function createGymGoal(gym: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO personal_goals (gym_id, name, status) VALUES (?, ?, 'active')",
    [gym, name],
  );
  return insertId as number;
}

/** #4088 — a Base Personal Goal no gym imported; its id is drawn from the gym goals' sequence, so no gym goal shares it. */
async function createUnimportedBaseGoal(name: string): Promise<number> {
  const id = await allocateTestBaseGoalId();
  await db.query('INSERT INTO base_personal_goals (id, name, created_by) VALUES (?, ?, ?)', [id, name, 'System']);
  return id;
}

function post(body: Record<string, unknown>, gym = gymId) {
  return request.post(PATH).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);
}

function put(id: number | string, body: Record<string, unknown>, gym = gymId) {
  return request.put(`${PATH}/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);
}

function del(id: number | string, gym = gymId) {
  return request.delete(`${PATH}/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
}

function list(query = '', gym = gymId) {
  return request.get(`${PATH}${query}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
}

function get(id: number | string, gym = gymId) {
  return request.get(`${PATH}/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
}

/** Assigns a goal and returns the created row, failing loudly if it did not. */
async function assign(body: Record<string, unknown> = {}) {
  const res = await post({ member_id: memberId, personal_goal_id: gymGoalId, ...body });
  expect(res.status).toBe(201);
  return res.body;
}

beforeAll(async () => {
  gymId = await createTestGym('MPG Test Gym');
  await createTestMembership(gymId, 'admin');

  // Same TEST_USER_ID as an admin of a second gym — lets the tenant-isolation
  // cases pass the auth/module-access middleware and reach the router's own
  // gym_id ownership checks.
  otherGymId = await createTestGym('MPG Other Gym');
  await createTestMembership(otherGymId, 'admin');

  // front_desk has 'R' on NUTRITION: it may list, but every write is a 403.
  frontDeskGymId = await createTestGym('MPG Front Desk Gym');
  await createTestMembership(frontDeskGymId, 'front_desk');

  // #1070 §2: trainer_performance has 'R_ASSIGNED' on NUTRITION and an 'RW'
  // override on `nutrition.personal_goals` — the key this router is mounted
  // behind, so the goals a member holds are writable by that role too.
  trainerGymId = await createTestGym('MPG Trainer Gym');
  await createTestMembership(trainerGymId, 'trainer_performance');

  memberId = await createMember(gymId, `MPG Member ${RUN}`);
  otherMemberId = await createMember(gymId, `MPG Second Member ${RUN}`);
  otherGymMemberId = await createMember(otherGymId, `MPG Foreign Member ${RUN}`);

  trainerMemberId = await createMember(trainerGymId, `MPG Trainer Member ${RUN}`);

  gymGoalId = await createGymGoal(gymId, `MPG Gym Goal ${RUN}`);
  trainerGymGoalId = await createGymGoal(trainerGymId, `MPG Trainer Goal ${RUN}`);
  secondGymGoalId = await createGymGoal(gymId, `MPG Gym Goal Two ${RUN}`);
  otherGymGoalId = await createGymGoal(otherGymId, `MPG Foreign Goal ${RUN}`);

  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM base_personal_goals WHERE slug = 'weight_loss'",
  );
  systemGoalId = rows[0]?.id;
  await importBasePersonalGoals(gymId, [systemGoalId], 'Test User');
  const { rows: copies } = await db.query<{ id: number }>(
    'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [gymId, systemGoalId],
  );
  importedGoalId = copies[0].id;
});

afterAll(async () => {
  // Every FK is ON DELETE CASCADE and `cleanupTestGyms` names the table
  // explicitly; this suite writes no `gym_id IS NULL` row, so migration 206's
  // seeds are untouched.
  await cleanupTestGyms();
  await db.end();
});

// ---------------------------------------------------------------------------
// Auth guard
// ---------------------------------------------------------------------------

describe('assigned personal goals — auth guard', () => {
  it('returns 401 without auth', async () => {
    expect((await request.get(PATH)).status).toBe(401);
    expect((await request.post(PATH).send({})).status).toBe(401);
    expect((await request.put(`${PATH}/1`).send({})).status).toBe(401);
    expect((await request.delete(`${PATH}/1`)).status).toBe(401);
  });

  it('returns 401 when authenticated without an x-gym-id header', async () => {
    const res = await request.get(PATH).set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Role guard — front_desk reads but never writes
// ---------------------------------------------------------------------------

describe('assigned personal goals — role guard', () => {
  it('lets front_desk list', async () => {
    const res = await list('', frontDeskGymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('returns 403 for front_desk on assign, edit and unassign', async () => {
    const created = await assign();
    expect((await post({ member_id: memberId, personal_goal_id: gymGoalId }, frontDeskGymId)).status).toBe(403);
    expect((await put(created.id, { status: 'achieved' }, frontDeskGymId)).status).toBe(403);
    expect((await del(created.id, frontDeskGymId)).status).toBe(403);
    await del(created.id);
  });
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('assigned personal goals — assign', () => {
  it('assigns a gym goal with every field and reports the shape back', async () => {
    const res = await post({
      member_id: memberId,
      personal_goal_id: gymGoalId,
      target_value: 5,
      target_unit: 'kg',
      start_date: '2026-01-01',
      target_date: '2026-06-30',
      notes: 'Agreed at the intake session',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      member_id: memberId,
      personal_goal_id: gymGoalId,
      target_unit: 'kg',
      status: 'in_progress',
      notes: 'Agreed at the intake session',
      member_name: `MPG Member ${RUN}`,
      goal_name: `MPG Gym Goal ${RUN}`,
    });
    // A DECIMAL comes back from mysql2 as a string; the router reports a number.
    expect(res.body.target_value).toBe(5);
    expect(typeof res.body.target_value).toBe('number');
    expect(res.body.created_by).toBe('Test User');
    expect(String(res.body.start_date)).toContain('2026-01-01');
    await del(res.body.id);
  });

  it("reports the goal's description beside its image, for the thumbnail preview (#4089)", async () => {
    const goalId = await createGymGoal(gymId, `MPG Described ${RUN}`);
    await db.query('UPDATE personal_goals SET description = ? WHERE id = ?', ['Lose fat, keep muscle', goalId]);
    const res = await post({ member_id: memberId, personal_goal_id: goalId });
    expect(res.status).toBe(201);
    expect(res.body.goal_description).toBe('Lose fat, keep muscle');
    expect(res.body).toHaveProperty('goal_image_url');
    await del(res.body.id);
  });

  it('defaults the status to in_progress and leaves every optional field empty', async () => {
    const created = await assign();
    expect(created.status).toBe('in_progress');
    expect(created.target_value).toBeNull();
    expect(created.target_unit).toBeNull();
    expect(created.start_date).toBeNull();
    expect(created.target_date).toBeNull();
    expect(created.notes).toBeNull();
    await del(created.id);
  });

  it('refuses a System goal the gym has not imported, and assigns its imported copy (#4088)', async () => {
    const unimported = await createUnimportedBaseGoal(`MPG Unimported ${RUN}`);
    const refused = await post({ member_id: memberId, personal_goal_id: unimported });
    expect(refused.status).toBe(404);
    await deleteTestSystemPersonalGoals('id = ?', [unimported]);
    const res = await post({ member_id: memberId, personal_goal_id: importedGoalId });
    expect(res.status).toBe(201);
    expect(res.body.goal_gym_id).toBe(gymId);
    expect(res.body.goal_name).toBe('Weight Loss');
    await del(res.body.id);
  });

  it('accepts an explicit status on assign', async () => {
    const res = await post({ member_id: memberId, personal_goal_id: gymGoalId, status: 'achieved' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('achieved');
    await del(res.body.id);
  });
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('assigned personal goals — validation', () => {
  it('requires member_id and personal_goal_id', async () => {
    expect((await post({ personal_goal_id: gymGoalId })).status).toBe(400);
    expect((await post({ member_id: memberId })).status).toBe(400);
  });

  it('refuses an unknown status', async () => {
    const res = await post({ member_id: memberId, personal_goal_id: gymGoalId, status: 'paused' });
    expect(res.status).toBe(400);
  });

  it('refuses a negative target value and a malformed date', async () => {
    expect((await post({ member_id: memberId, personal_goal_id: gymGoalId, target_value: -1 })).status).toBe(400);
    expect((await post({ member_id: memberId, personal_goal_id: gymGoalId, start_date: '01/01/2026' })).status).toBe(400);
    expect((await post({ member_id: memberId, personal_goal_id: gymGoalId, start_date: '2026-02-31' })).status).toBe(400);
  });

  it('refuses a unit with no value, and a target date before the start date', async () => {
    expect((await post({ member_id: memberId, personal_goal_id: gymGoalId, target_unit: 'kg' })).status).toBe(400);
    const res = await post({
      member_id: memberId, personal_goal_id: gymGoalId,
      start_date: '2026-06-01', target_date: '2026-01-01',
    });
    expect(res.status).toBe(400);
  });

  it('clears the unit with the target value, and ignores target_type / target_unit on edit (#2133 §2)', async () => {
    const created = await assign({ target_value: 5, target_unit: 'kg' });
    const edit = await put(created.id, { notes: 'x', target_unit: 'lb', target_type: 'relative' });
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({ target_unit: 'kg', target_type: created.target_type });
    const res = await put(created.id, { target_value: null });
    expect(res.status).toBe(200);
    expect(res.body.target_unit).toBeNull();
    await del(created.id);
  });

  it('defaults the start date to the initial reading day, unless one is given (#2133 §3)', async () => {
    const withReading = await assign({ initial_reading: 80, initial_reading_at: '2026-03-04 09:00:00' });
    expect(String(withReading.start_date)).toContain('2026-03-04');
    await del(withReading.id);
    const explicit = await assign({ initial_reading: 80, start_date: '2026-02-01' });
    expect(String(explicit.start_date)).toContain('2026-02-01');
    await del(explicit.id);
    const none = await assign({});
    expect(none.start_date).toBeNull();
    await del(none.id);
  });

  it('refuses a target date the stored start date is after', async () => {
    const created = await assign({ start_date: '2026-06-01' });
    expect((await put(created.id, { target_date: '2026-01-01' })).status).toBe(400);
    expect((await put(created.id, { target_date: '2026-12-01' })).status).toBe(200);
    await del(created.id);
  });
});

// ---------------------------------------------------------------------------
// Key invariant: one live, in-progress assignment per (member, goal)
// ---------------------------------------------------------------------------

describe('assigned personal goals — one live assignment per goal', () => {
  it('refuses a second live in-progress assignment of the same goal', async () => {
    const first = await assign();
    const second = await post({ member_id: memberId, personal_goal_id: gymGoalId });
    expect(second.status).toBe(409);
    await del(first.id);
  });

  it('allows the same goal again once the first is achieved, and refuses reopening it', async () => {
    const first = await assign();
    expect((await put(first.id, { status: 'achieved' })).status).toBe(200);
    const secondRes = await post({ member_id: memberId, personal_goal_id: gymGoalId });
    expect(secondRes.status).toBe(201);
    const second = secondRes.body;
    // Reopening the achieved one would collide with the live replacement.
    expect((await put(first.id, { status: 'in_progress' })).status).toBe(409);
    await del(first.id);
    await del(second.id);
  });

  it('allows the same goal for a different member, and a different goal for the same member', async () => {
    const mine = await assign();
    const theirsRes = await post({ member_id: otherMemberId, personal_goal_id: gymGoalId });
    expect(theirsRes.status).toBe(201);
    const theirs = theirsRes.body;
    const secondRes = await post({ member_id: memberId, personal_goal_id: secondGymGoalId });
    expect(secondRes.status).toBe(201);
    const second = secondRes.body;
    await del(mine.id);
    await del(theirs.id);
    await del(second.id);
  });

  it('allows re-assigning a goal that was unassigned', async () => {
    const first = await assign();
    expect((await del(first.id)).status).toBe(204);
    const againRes = await post({ member_id: memberId, personal_goal_id: gymGoalId });
    expect(againRes.status).toBe(201);
    await del(againRes.body.id);
  });
});

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

describe('assigned personal goals — edit', () => {
  it('is a partial update: an unmentioned field keeps what it is stored with', async () => {
    const created = await assign({
      target_value: 5, target_unit: 'kg', start_date: '2026-01-01', notes: 'Original',
    });
    const res = await put(created.id, { status: 'achieved' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'achieved', target_unit: 'kg', notes: 'Original' });
    expect(res.body.target_value).toBe(5);
    expect(String(res.body.start_date)).toContain('2026-01-01');
    expect(res.body.modified_by).toBe('Test User');
    await del(created.id);
  });

  it('clears a field on an explicit null', async () => {
    const created = await assign({ notes: 'Original', start_date: '2026-01-01' });
    const res = await put(created.id, { notes: null, start_date: null });
    expect(res.status).toBe(200);
    expect(res.body.notes).toBeNull();
    expect(res.body.start_date).toBeNull();
    await del(created.id);
  });

  it('never moves the member or the goal', async () => {
    const created = await assign();
    const res = await put(created.id, { member_id: otherMemberId, personal_goal_id: secondGymGoalId });
    expect(res.status).toBe(200);
    expect(res.body.member_id).toBe(memberId);
    expect(res.body.personal_goal_id).toBe(gymGoalId);
    await del(created.id);
  });

  it('returns 404 for an unknown id', async () => {
    expect((await put(99999999, { status: 'achieved' })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Unassign (soft delete)
// ---------------------------------------------------------------------------

describe('assigned personal goals — unassign', () => {
  it('soft deletes, hides the row from the list and keeps its progress status', async () => {
    const created = await assign({ status: 'achieved' });
    expect((await del(created.id)).status).toBe(204);

    const after = await list(`?member_id=${memberId}`);
    expect(after.body.items.some((r: any) => r.id === created.id)).toBe(false);
    expect((await get(created.id)).status).toBe(404);

    const { rows } = await db.query<{ status: string; deleted_at: string | null; deleted_by: string | null }>(
      'SELECT status, deleted_at, deleted_by FROM member_personal_goals WHERE id = ?',
      [created.id],
    );
    expect(rows[0].status).toBe('achieved');
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBe('Test User');
  });

  it('returns 409 when it is already deleted', async () => {
    const created = await assign();
    expect((await del(created.id)).status).toBe(204);
    expect((await del(created.id)).status).toBe(409);
  });
});

describe('assigned personal goals — unassign permanently (#1428)', () => {
  function delPermanent(id: number | string, gym = gymId) {
    return request.delete(`${PATH}/${id}/permanent`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  }

  it('hard deletes the assignment and its readings and keeps the goal definition', async () => {
    const created = await assign();
    await db.query(
      "INSERT INTO member_personal_goal_readings (gym_id, member_personal_goal_id, value, recorded_at, is_initial) VALUES (?, ?, 80, UTC_TIMESTAMP(), 1)",
      [gymId, created.id],
    );

    expect((await delPermanent(created.id)).status).toBe(204);

    const a = await db.query('SELECT id FROM member_personal_goals WHERE id = ?', [created.id]);
    const r = await db.query('SELECT id FROM member_personal_goal_readings WHERE member_personal_goal_id = ?', [created.id]);
    const g = await db.query('SELECT id FROM personal_goals WHERE id = ?', [gymGoalId]);
    expect(a.rows).toHaveLength(0);
    expect(r.rows).toHaveLength(0);
    expect(g.rows).toHaveLength(1);
    expect((await delPermanent(created.id)).status).toBe(404);
  });

  it('is gym scoped and refused for a role without write access', async () => {
    const created = await assign();
    expect((await delPermanent(created.id, otherGymId)).status).toBe(404);
    expect((await delPermanent(created.id, frontDeskGymId)).status).toBe(403);
    const still = await db.query('SELECT id FROM member_personal_goals WHERE id = ?', [created.id]);
    expect(still.rows).toHaveLength(1);
    // Leave no live assignment behind: the suites below assign this goal again.
    expect((await delPermanent(created.id)).status).toBe(204);
  });
});

// ---------------------------------------------------------------------------
// List, filters and search
// ---------------------------------------------------------------------------

describe('assigned personal goals — list', () => {
  it('filters by member and by status, and searches member, goal and notes', async () => {
    const mine = await assign({ notes: `needle-${RUN}` });
    const theirsRes = await post({ member_id: otherMemberId, personal_goal_id: secondGymGoalId });
    expect(theirsRes.status).toBe(201);
    const theirs = theirsRes.body;
    expect((await put(theirs.id, { status: 'abandoned' })).status).toBe(200);

    const byMember = await list(`?member_id=${memberId}`);
    expect(byMember.status).toBe(200);
    expect(byMember.body.items.every((r: any) => r.member_id === memberId)).toBe(true);
    expect(byMember.body.items.some((r: any) => r.id === mine.id)).toBe(true);

    const byStatus = await list('?status=abandoned');
    expect(byStatus.body.items.every((r: any) => r.status === 'abandoned')).toBe(true);
    expect(byStatus.body.items.some((r: any) => r.id === theirs.id)).toBe(true);

    const byNotes = await list(`?search=needle-${RUN}`);
    expect(byNotes.body.items.map((r: any) => r.id)).toContain(mine.id);

    const byGoal = await list(`?search=${encodeURIComponent(`MPG Gym Goal Two ${RUN}`)}`);
    expect(byGoal.body.items.map((r: any) => r.id)).toContain(theirs.id);

    await del(mine.id);
    await del(theirs.id);
  });

  it('refuses an unknown status filter and a malformed member filter', async () => {
    expect((await list('?status=paused')).status).toBe(400);
    expect((await list('?member_id=abc')).status).toBe(400);
  });

  it('reports the paging envelope', async () => {
    const res = await list('?limit=1&offset=0');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ limit: 1, offset: 0 });
    expect(typeof res.body.total).toBe('number');
  });
});

// ---------------------------------------------------------------------------
// Tenant isolation
// ---------------------------------------------------------------------------

/**
 * #1034 §5/§7/§8/§12 — the assignment is an **independent snapshot** of the Gym
 * Goal it was created from: it inherits the catalogue's target and name, and
 * neither moves when the catalogue does.
 */
describe('assigned personal goals — the Gym Goal snapshot (#1034)', () => {
  /** A gym goal with a measurable target of its own. */
  async function createMeasurableGoal(name: string, value: number, unit: string): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO personal_goals (gym_id, name, status, target_value, target_unit)
       VALUES (?, ?, 'active', ?, ?)`,
      [gymId, name, value, unit],
    );
    return insertId as number;
  }

  it('inherits the catalogue target when the request does not name one (§7)', async () => {
    const goal = await createMeasurableGoal(`MPG Snap A ${RUN}`, 3, 'kg');
    const member = await createMember(gymId, `MPG Snap A Member ${RUN}`);
    const res = await post({ member_id: member, personal_goal_id: goal });
    expect(res.status).toBe(201);
    // The snapshot is the server's, not the form's: any client gets it.
    expect(res.body.target_value).toBe(3);
    expect(res.body.target_unit).toBe('kg');
  });

  it('keeps the member-specific target the request did name (§8)', async () => {
    const goal = await createMeasurableGoal(`MPG Snap B ${RUN}`, 3, 'kg');
    const a = await createMember(gymId, `MPG Snap B One ${RUN}`);
    const b = await createMember(gymId, `MPG Snap B Two ${RUN}`);
    const first = await post({ member_id: a, personal_goal_id: goal, target_value: 5 });
    const second = await post({ member_id: b, personal_goal_id: goal, target_value: 8, target_unit: 'lb' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    // The same Gym Goal, three different targets — §8's own worked example.
    expect(first.body.target_value).toBe(5);
    // The unit still inherits beside an overridden value (§5: "the unit should
    // normally be inherited from the Gym Goal").
    expect(first.body.target_unit).toBe('kg');
    expect(second.body).toMatchObject({ target_value: 8, target_unit: 'lb' });
  });

  it('takes an explicit null as a clear rather than inheriting over it', async () => {
    const goal = await createMeasurableGoal(`MPG Snap C ${RUN}`, 3, 'kg');
    const member = await createMember(gymId, `MPG Snap C Member ${RUN}`);
    const res = await post({ member_id: member, personal_goal_id: goal, target_value: null });
    expect(res.status).toBe(201);
    expect(res.body.target_value).toBeNull();
    // …and the unit does not come along on its own, which would be a unit with
    // nothing to qualify — a 400 the member never asked for.
    expect(res.body.target_unit).toBeNull();
  });

  it('is not moved by a later edit of the Gym Goal (§7, the acceptance criteria)', async () => {
    const goal = await createMeasurableGoal(`MPG Snap D ${RUN}`, 3, 'kg');
    const member = await createMember(gymId, `MPG Snap D Member ${RUN}`);
    const assigned = await post({ member_id: member, personal_goal_id: goal });
    expect(assigned.status).toBe(201);

    // The gym renames the goal and doubles its target.
    await db.query(
      'UPDATE personal_goals SET name = ?, target_value = 5, target_unit = ? WHERE id = ?',
      [`MPG Snap D Renamed ${RUN}`, 'lb', goal],
    );

    const after = await get(assigned.body.id);
    expect(after.status).toBe(200);
    expect(after.body.target_value).toBe(3);
    expect(after.body.target_unit).toBe('kg');
    // §12: the name is snapshotted too, so the member's record still reads what
    // it was agreed under.
    expect(after.body.goal_name).toBe(`MPG Snap D ${RUN}`);

    const listed = await list(`?member_id=${member}`);
    expect(listed.body.items[0].goal_name).toBe(`MPG Snap D ${RUN}`);
  });

  it('falls back to the live name only for a row assigned before the snapshot existed', async () => {
    // Migration 218 writes no backfill: such a row has no snapshot to recover,
    // so the catalogue's current name is its one fallback (#635 §16's shape).
    const goal = await createGymGoal(gymId, `MPG Snap E ${RUN}`);
    const member = await createMember(gymId, `MPG Snap E Member ${RUN}`);
    const assigned = await post({ member_id: member, personal_goal_id: goal });
    expect(assigned.status).toBe(201);
    await db.query('UPDATE member_personal_goals SET goal_name = NULL WHERE id = ?', [assigned.body.id]);
    await db.query('UPDATE personal_goals SET name = ? WHERE id = ?', [`MPG Snap E Live ${RUN}`, goal]);

    const after = await get(assigned.body.id);
    expect(after.body.goal_name).toBe(`MPG Snap E Live ${RUN}`);
  });

  it('inherits nothing from a goal that has no target', async () => {
    const goal = await createGymGoal(gymId, `MPG Snap F ${RUN}`);
    const member = await createMember(gymId, `MPG Snap F Member ${RUN}`);
    const res = await post({ member_id: member, personal_goal_id: goal });
    expect(res.status).toBe(201);
    expect(res.body.target_value).toBeNull();
    expect(res.body.target_unit).toBeNull();
  });

  it('snapshots an imported System goal\'s target and name just the same', async () => {
    const member = await createMember(gymId, `MPG Snap G Member ${RUN}`);
    const res = await post({ member_id: member, personal_goal_id: importedGoalId });
    expect(res.status).toBe(201);
    // Migration 218 seeds Weight Loss at 3 kg (§2); migration 245 (#1229) makes it
    // the relative target -3 kg.
    expect(res.body).toMatchObject({ target_value: -3, target_unit: 'kg', goal_name: 'Weight Loss' });
  });

  it('still refuses a unit the inherited pair cannot support', async () => {
    const goal = await createGymGoal(gymId, `MPG Snap H ${RUN}`);
    const member = await createMember(gymId, `MPG Snap H Member ${RUN}`);
    const res = await post({ member_id: member, personal_goal_id: goal, target_unit: 'kg' });
    expect(res.status).toBe(400);
  });
});

describe('assigned personal goals — tenant isolation', () => {
  it('refuses a member of another gym', async () => {
    const res = await post({ member_id: otherGymMemberId, personal_goal_id: gymGoalId });
    expect(res.status).toBe(404);
  });

  it('refuses a goal of another gym', async () => {
    const res = await post({ member_id: memberId, personal_goal_id: otherGymGoalId });
    expect(res.status).toBe(404);
  });

  it('refuses a goal the gym has deleted from its catalogue', async () => {
    const retired = await createGymGoal(gymId, `MPG Retired Goal ${RUN}`);
    await db.query("UPDATE personal_goals SET status = 'deleted', deleted_at = UTC_TIMESTAMP() WHERE id = ?", [retired]);
    const res = await post({ member_id: memberId, personal_goal_id: retired });
    expect(res.status).toBe(404);
  });

  it("hides another gym's assignment from the list and from every single-row route", async () => {
    const created = await assign();
    expect((await list('', otherGymId)).body.items.some((r: any) => r.id === created.id)).toBe(false);
    expect((await get(created.id, otherGymId)).status).toBe(404);
    expect((await put(created.id, { status: 'achieved' }, otherGymId)).status).toBe(404);
    expect((await del(created.id, otherGymId)).status).toBe(404);
    await del(created.id);
  });
});

// ---------------------------------------------------------------------------
// Statuses endpoint
// ---------------------------------------------------------------------------

describe('assigned personal goals — statuses', () => {
  it('serves the accepted set the writes validate against', async () => {
    const res = await request.get(`${PATH}/statuses`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.statuses).toEqual(['in_progress', 'achieved', 'abandoned']);
  });
});

// ---------------------------------------------------------------------------
// #1070 §2 — the Personal Trainer's feature-level override
// ---------------------------------------------------------------------------

describe('assigned personal goals — Personal Trainer access (#1070)', () => {
  it('lets a Personal Trainer assign, edit and remove a goal', async () => {
    const created = await post(
      { member_id: trainerMemberId, personal_goal_id: trainerGymGoalId, target_value: 3, target_unit: 'kg' },
      trainerGymId,
    );
    expect(created.status).toBe(201);

    const edited = await put(created.body.id, { target_value: 5 }, trainerGymId);
    expect(edited.status).toBe(200);
    expect(Number(edited.body.target_value)).toBe(5);

    expect((await del(created.body.id, trainerGymId)).status).toBe(204);
  });

  it('still refuses a role the override was not declared for', async () => {
    const res = await post({ member_id: memberId, personal_goal_id: gymGoalId }, frontDeskGymId);
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// #4088 — a Personal Goal members hold cannot be deleted
// ---------------------------------------------------------------------------

describe('deleting a Personal Goal that members hold (#4088)', () => {
  const deleteGoal = (id: number, gym = gymId) =>
    request.delete(`/personal-goals/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  it('refuses with 409 goal_assigned and the member count, counting each member once', async () => {
    const goal = await createGymGoal(gymId, `MPG Del Held ${RUN}`);
    const a = await createMember(gymId, `MPG Del A ${RUN}`);
    const b = await createMember(gymId, `MPG Del B ${RUN}`);
    expect((await post({ member_id: a, personal_goal_id: goal })).status).toBe(201);
    expect((await post({ member_id: b, personal_goal_id: goal, status: 'achieved' })).status).toBe(201);
    // An achieved goal of the same member is still an assignment of that member.
    expect((await post({ member_id: a, personal_goal_id: goal, status: 'achieved' })).status).toBe(201);

    const res = await deleteGoal(goal);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'goal_assigned', assigned_members: 2 });
    expect(res.body.error).toBe('This goal cannot be deleted because it is assigned to 2 members.');
    const { rows } = await db.query<{ status: string }>('SELECT status FROM personal_goals WHERE id = ?', [goal]);
    expect(rows[0].status).toBe('active');
  });

  it('deletes an imported goal once its assignments are removed', async () => {
    const member = await createMember(gymId, `MPG Del Imported ${RUN}`);
    const { rows: [base] } = await db.query<{ id: number }>(
      "SELECT id FROM base_personal_goals WHERE slug = 'energy'",
    );
    await importBasePersonalGoals(gymId, [base.id], 'Test User');
    const { rows: [copy] } = await db.query<{ id: number }>(
      'SELECT id FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id = ?', [gymId, base.id],
    );
    const assigned = await post({ member_id: member, personal_goal_id: copy.id });
    expect(assigned.status).toBe(201);
    expect((await deleteGoal(copy.id)).status).toBe(409);

    expect((await del(assigned.body.id)).status).toBe(204);
    expect((await deleteGoal(copy.id)).status).toBe(204);
  });

  it('ignores an assignment of a deleted member', async () => {
    const goal = await createGymGoal(gymId, `MPG Del Gone ${RUN}`);
    const member = await createMember(gymId, `MPG Del Gone Member ${RUN}`);
    expect((await post({ member_id: member, personal_goal_id: goal })).status).toBe(201);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [member]);
    expect((await deleteGoal(goal)).status).toBe(204);
  });
});
