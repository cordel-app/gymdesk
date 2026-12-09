// #4155 — a Promotion's active window is inclusive calendar days, and the
// Admin picker's list, the apply path and the expiry sweep agree on it.
//
// The editor stores a date-only End Date as midnight, so the apply path used to
// reject a Promotion for the whole of its last day (comparing that midnight to
// "now") while `GET /promotions?active_on=<today>` still offered it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const SECRET = 'test-promotion-window-secret';
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** `days` from today (UTC), as the `YYYY-MM-DD` the promotion editor submits. */
function day(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

let gymId: string;
let planId: number;

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Promotion Window Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'staff_only', '1')`,
    [gymId, `Window Plan ${uniq()}`],
  );
  planId = insertId;
});

afterAll(async () => {
  delete process.env.INTERNAL_JOBS_SECRET;
  await cleanupTestGyms();
  await db.end();
});

async function createPromo(startsAt: string, endsAt: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                            only_applicable_for_new_members)
     VALUES (?, ?, ?, ?, 'active', 1, 0)`,
    [gymId, `Window Promo ${uniq()}`, startsAt, endsAt],
  );
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId],
  );
  return insertId;
}

async function createMember(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Window Member', `pw-${uniq()}@test.com`],
  );
  return insertId;
}

async function listedIds(activeOn: string): Promise<number[]> {
  const res = await request
    .get(`/promotions?lifecycle_status=active&active_on=${activeOn}&membership_plan_id=${planId}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);
  expect(res.status).toBe(200);
  return res.body.map((p: any) => Number(p.id));
}

async function assignWith(promotionId: number) {
  const memberId = await createMember();
  return request
    .post(`/membership-plans/${planId}/assign`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({
      member_ids: [memberId], owner_member_id: memberId, starts_at: day(0), promotion_ids: [promotionId],
    });
}

describe('Promotion active window (#4155)', () => {
  it('a Promotion ending today (stored at midnight) is listed and applicable all day', async () => {
    const id = await createPromo(day(-10), day(0));
    expect(await listedIds(day(0))).toContain(id);
    const res = await assignWith(id);
    expect(res.status).toBe(201);
  });

  it('a Promotion starting later today is listed and applicable for the whole Start Date', async () => {
    const id = await createPromo(`${day(0)} 23:59:00`, day(10));
    expect(await listedIds(day(0))).toContain(id);
    const res = await assignWith(id);
    expect(res.status).toBe(201);
  });

  it('the day after the End Date it is neither listed nor applicable', async () => {
    const id = await createPromo(day(-10), day(-1));
    expect(await listedIds(day(0))).not.toContain(id);
    // Bypassing the picker: the backend still refuses it.
    const res = await assignWith(id);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/outside its active window/);
  });

  it('the day before the Start Date it is neither listed nor applicable', async () => {
    const id = await createPromo(day(1), day(10));
    expect(await listedIds(day(0))).not.toContain(id);
    const res = await assignWith(id);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/outside its active window/);
  });

  it('the list judges another day by the same inclusive rule', async () => {
    const id = await createPromo(day(2), day(4));
    expect(await listedIds(day(1))).not.toContain(id);
    expect(await listedIds(day(2))).toContain(id);
    expect(await listedIds(day(4))).toContain(id);
    expect(await listedIds(day(5))).not.toContain(id);
  });

  it('refuses an active_on that is not a calendar date', async () => {
    const res = await request
      .get('/promotions?active_on=2026-13-40')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('the expiry sweep leaves a Promotion active on its End Date and expires it the day after', async () => {
    const endsToday = await createPromo(day(-10), day(0));
    const endedYesterday = await createPromo(day(-10), day(-1));
    const run = await request.post('/promotion-lifecycle/run').set('X-Internal-Secret', SECRET);
    expect(run.status).toBe(200);
    const { rows } = await db.query(
      'SELECT id, lifecycle_status FROM promotions WHERE id IN (?, ?)', [endsToday, endedYesterday],
    );
    const status = new Map(rows.map((r: any) => [Number(r.id), r.lifecycle_status]));
    expect(status.get(endsToday)).toBe('active');
    expect(status.get(endedYesterday)).toBe('expired');
  });

  it('a save moving the End Date to today keeps the Promotion active', async () => {
    const id = await createPromo(day(-10), day(5));
    const res = await request
      .put(`/promotions/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ ends_at: day(0) });
    expect(res.status).toBe(200);
    const { rows } = await db.query('SELECT lifecycle_status FROM promotions WHERE id = ?', [id]);
    expect(rows[0].lifecycle_status).toBe('active');
  });
});
