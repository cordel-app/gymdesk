// #3562 — Home → Send Mass Communication: POST /mass-communications/audience and
// POST /mass-communications. Scopes, Granted-only, center overlap, send-time
// revalidation, idempotent retries, permissions and tenant isolation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let otherGymId: string;
let accountantGymId: string;
let centerA: number;
let centerB: number;
let otherGymCenter: number;
let mA: number; let mB: number; let mAB: number; let mOnline: number; let mNoPlan: number; let mRevoked: number;

const h = (gid: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });

async function member(gid: string, label: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gid, label, `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId as number;
}
async function center(gid: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gid, name, 'active']);
  return insertId as number;
}
async function plan(mode: string, centers: number[] = []): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode, online_access)
     VALUES (?, ?, 'active', 'public', 1, ?, 0)`,
    [gymId, `Plan ${mode} ${Math.random().toString(36).slice(2, 6)}`, mode],
  );
  for (const c of centers) {
    await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gymId, insertId, c]);
  }
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId as number;
}
async function assign(memberId: number, planId: number): Promise<void> {
  const um = await createTestDraftAssignment(gymId, memberId, planId);
  const res = await request.post(`/user-memberships/${um}/activate`).set(h(gymId)).send({ on_conflict: 'add' });
  if (res.status >= 300) throw new Error(`activate: ${res.status} ${JSON.stringify(res.body)}`);
}
async function alertsOf(mid: number): Promise<any[]> {
  const { rows } = await db.query(
    "SELECT payload FROM member_notifications WHERE gym_id = ? AND member_id = ? AND type = 'staff_message'",
    [gymId, mid],
  );
  return rows;
}
const audience = (gid: string, scopes: unknown) =>
  request.post('/mass-communications/audience').set(h(gid)).send({ scopes });
const key = () => `k${Date.now()}${Math.random().toString(36).slice(2, 10)}`;

beforeAll(async () => {
  gymId = await createTestGym('Mass comm gym');
  otherGymId = await createTestGym('Mass comm other gym');
  accountantGymId = await createTestGym('Mass comm accountant gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(accountantGymId, 'accountant');
  centerA = await center(gymId, 'Centre A');
  centerB = await center(gymId, 'Centre B');
  otherGymCenter = await center(otherGymId, 'Foreign');

  const planA = await plan('specific_centers', [centerA]);
  const planB = await plan('specific_centers', [centerB]);
  const planOnline = await plan('online');
  mA = await member(gymId, 'a'); await assign(mA, planA);
  mB = await member(gymId, 'b'); await assign(mB, planB);
  mAB = await member(gymId, 'ab'); await assign(mAB, planA); await assign(mAB, planB);
  mOnline = await member(gymId, 'online'); await assign(mOnline, planOnline);
  mNoPlan = await member(gymId, 'noplan');
  mRevoked = await member(gymId, 'revoked'); await assign(mRevoked, planA);
  await db.query("UPDATE members SET access_rights = 'revoked' WHERE id = ?", [mRevoked]);
  await member(otherGymId, 'foreign');
});

describe('POST /mass-communications/audience', () => {
  it('401 unauthenticated, 403 for a role without the feature write', async () => {
    expect((await request.post('/mass-communications/audience').set('x-gym-id', gymId).send({ scopes: { all_members: true } })).status).toBe(401);
    expect((await audience(accountantGymId, { all_members: true })).status).toBe(403);
  });

  it('400 for no scope or a center of another gym', async () => {
    expect((await audience(gymId, {})).status).toBe(400);
    expect((await audience(gymId, { center_ids: [otherGymCenter] })).status).toBe(400);
  });

  it('#3619: 400 for overlapping scopes', async () => {
    expect((await audience(gymId, { all_members: true, online: true })).status).toBe(400);
    expect((await audience(gymId, { all_centers: true, center_ids: [centerA] })).status).toBe(400);
  });

  it('counts unique Granted members per scope, deduplicating overlaps', async () => {
    // All members: everyone Granted, revoked excluded, other gym excluded.
    expect((await audience(gymId, { all_members: true })).body.count).toBe(5);
    expect((await audience(gymId, { center_ids: [centerA] })).body.count).toBe(2); // mA, mAB (not revoked)
    expect((await audience(gymId, { center_ids: [centerA, centerB] })).body.count).toBe(3); // mAB once
    expect((await audience(gymId, { all_centers: true })).body.count).toBe(3);
    expect((await audience(gymId, { online: true })).body.count).toBe(1);
    expect((await audience(gymId, { online: true, center_ids: [centerB] })).body.count).toBe(3);
    expect((await audience(gymId, { online: true, all_centers: true })).body.count).toBe(4); // 3 physical + mOnline
    expect((await audience(otherGymId, { all_members: true })).body.count).toBe(1);
  });
});

describe('POST /mass-communications', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    scopes: { center_ids: [centerA, centerB] }, title: ' Closure ', message: ' Closed on Monday. ',
    send_key: key(), expected_recipients: 3, ...over,
  });

  it('400 for an empty subject or message, or no send key', async () => {
    expect((await request.post('/mass-communications').set(h(gymId)).send(body({ title: '  ' }))).status).toBe(400);
    expect((await request.post('/mass-communications').set(h(gymId)).send(body({ message: '' }))).status).toBe(400);
    expect((await request.post('/mass-communications').set(h(gymId)).send(body({ send_key: undefined }))).status).toBe(400);
  });

  it('409 audience_changed when the confirmed count no longer matches, sending nothing', async () => {
    const res = await request.post('/mass-communications').set(h(gymId)).send(body({ expected_recipients: 7 }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'audience_changed', count: 3 });
    expect(await alertsOf(mA)).toHaveLength(0);
  });

  it('sends one alert per member once, and a retry with the same key writes nothing', async () => {
    const b = body();
    const res = await request.post('/mass-communications').set(h(gymId)).send(b);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ recipients: 3, already_sent: false });
    for (const m of [mA, mB, mAB]) {
      const rows = await alertsOf(m);
      expect(rows).toHaveLength(1);
      const p = typeof rows[0].payload === 'string' ? JSON.parse(rows[0].payload) : rows[0].payload;
      expect(p).toMatchObject({ title: 'Closure', message: 'Closed on Monday.' });
    }
    for (const m of [mOnline, mNoPlan, mRevoked]) expect(await alertsOf(m)).toHaveLength(0);

    const retry = await request.post('/mass-communications').set(h(gymId)).send(b);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual({ recipients: 3, already_sent: true });
    expect(await alertsOf(mAB)).toHaveLength(1);
  });

  it('recovers a stale undelivered claim instead of blocking the key for ever', async () => {
    const k = key();
    await db.query(
      `INSERT INTO mass_communications (gym_id, send_key, title, message, scopes, recipients, created_at)
       VALUES (?, ?, 't', 'm', JSON_OBJECT(), 1, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE))`,
      [gymId, k],
    );
    const res = await request.post('/mass-communications').set(h(gymId))
      .send({ scopes: { online: true }, title: 'Recovered', message: 'm', send_key: k, expected_recipients: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ recipients: 1, already_sent: false });
    expect(await alertsOf(mOnline)).toHaveLength(1);
    // A fresh undelivered claim is still a send in flight.
    const k2 = key();
    await db.query(
      `INSERT INTO mass_communications (gym_id, send_key, title, message, scopes, recipients) VALUES (?, ?, 't', 'm', JSON_OBJECT(), 1)`,
      [gymId, k2],
    );
    const busy = await request.post('/mass-communications').set(h(gymId))
      .send({ scopes: { online: true }, title: 'x', message: 'm', send_key: k2, expected_recipients: 1 });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('send_in_progress');
  });

  it('the alert reaches the member through GET /me/notifications as a staff message', async () => {
    // Read back through the table the Members App reads; the category is derived on read.
    const { rows } = await db.query(
      "SELECT COUNT(*) AS n FROM member_notifications WHERE gym_id = ? AND type = 'staff_message'", [gymId],
    );
    expect(Number(rows[0].n)).toBe(4); // three from the send, one from the recovered claim
  });

  it('403 for a role without the feature write, and no cross-gym recipients', async () => {
    expect((await request.post('/mass-communications').set(h(accountantGymId))
      .send({ scopes: { all_members: true }, title: 'x', message: 'y', send_key: key(), expected_recipients: 0 })).status).toBe(403);
    const res = await request.post('/mass-communications').set(h(otherGymId))
      .send({ scopes: { all_members: true }, title: 'x', message: 'y', send_key: key(), expected_recipients: 1 });
    expect(res.status).toBe(200);
    expect(res.body.recipients).toBe(1);
    expect(await alertsOf(mNoPlan)).toHaveLength(0);
  });
  // #3563 stage 2: a mass communication carries the same optional icon as a one-Member one.
  it('stores a chosen icon in every alert, refuses an unknown one, and writes none when none is chosen', async () => {
    const send = (over: Record<string, unknown>) => request.post('/mass-communications').set(h(gymId))
      .send({ scopes: { online: true }, title: 'Iconed', message: 'm', send_key: key(), expected_recipients: 1, ...over });
    expect((await send({ icon: 'not_an_icon' })).status).toBe(400);
    expect((await send({ icon: 'trophy' })).status).toBe(200);
    expect((await send({ icon: null })).status).toBe(200);
    const payloads = (await alertsOf(mOnline))
      .map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload))
      .filter((p) => p.title === 'Iconed');
    expect(payloads).toHaveLength(2);
    expect(payloads.filter((p) => p.icon === 'trophy')).toHaveLength(1);
    expect(payloads.filter((p) => !('icon' in p))).toHaveLength(1);
  });
});
