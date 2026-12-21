// #3575: GET /members/:memberId/training-progress — the staff Training Plan Progress sub-tab.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let accountantGymId: string;
let otherGymId: string;
let memberId: number;

const day = (offset: number) => DateTime.now().setZone('Europe/Madrid').plus({ days: offset }).toISODate() as string;
const today = day(0);
const yesterday = day(-1);
// A workout's weekday: 0=Monday … 6=Sunday (#4662).
const weekdayOf = (d: string) => DateTime.fromISO(d, { zone: 'UTC' }).weekday - 1;

async function plan(status: string, start: string, end: string | null, mtpStatus = status === 'draft' ? 'active' : status): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO training_plans (gym_id, member_id, name, status, start_date, end_date) VALUES (?, ?, 'Plan', ?, ?, ?)`,
    [gymId, memberId, status, start, end],
  );
  await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, training_plan_id, status) VALUES (?, ?, ?, ?)`,
    [gymId, memberId, insertId, mtpStatus],
  );
  return insertId;
}

async function workout(planId: number, name: string, position: number, weekday: number | null, blocks: number): Promise<number[]> {
  const { insertId: wId } = await db.query(
    'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, ?, ?, ?)',
    [gymId, planId, name, position, weekday],
  );
  const ids: number[] = [];
  for (let i = 1; i <= blocks; i++) {
    ids.push((await db.query(
      `INSERT INTO workout_blocks (gym_id, workout_id, position, type) VALUES (?, ?, ?, 'Circuit')`, [gymId, wId, i])).insertId);
  }
  return ids;
}

async function log(blockId: number, date: string, level: 'done' | 'partial') {
  await db.query(
    'INSERT INTO workout_block_logs (gym_id, member_id, workout_block_id, logged_date, level) VALUES (?, ?, ?, ?, ?)',
    [gymId, memberId, blockId, date, level],
  );
}

const get = (gid: string, mid: number) =>
  request.get(`/members/${mid}/training-progress`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);

beforeAll(async () => {
  gymId = await createTestGym('Training Progress Gym');
  await createTestMembership(gymId, 'admin');
  accountantGymId = await createTestGym('Training Progress Accountant Gym');
  await createTestMembership(accountantGymId, 'accountant');
  otherGymId = await createTestGym('Training Progress Other Gym');
  await createTestMembership(otherGymId, 'admin');

  memberId = (await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Progress Member', ?)`, [gymId, `tp-${Date.now()}@test.com`])).insertId;

  // The current plan: "Daily" every day (two blocks) and "Strength" on today's weekday (one block).
  const active = await plan('active', day(-40), null);
  const [dailyA, dailyB] = await workout(active, 'Daily', 1, null, 2);
  await workout(active, 'Strength', 2, weekdayOf(today), 1);
  // A superseded version whose "daily " is the same series; a Draft that never was in force.
  const old = await plan('completed', day(-60), day(-41));
  const [oldDaily] = await workout(old, 'daily ', 1, null, 1);
  const draft = await plan('draft', day(1), null);
  await workout(draft, 'Draft Only', 1, null, 1);

  await log(dailyA, today, 'done');
  await log(dailyB, today, 'partial');
  await log(dailyA, yesterday, 'done');
  await log(dailyA, yesterday, 'partial'); // a second log of one block and date counts once, at the highest level
  await log(oldDaily, day(-50), 'done');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /members/:memberId/training-progress', () => {
  it('reports daily, weekly, monthly and per-workout compliance from the member\'s block logs', async () => {
    const res = await get(gymId, memberId).expect(200);
    expect(res.body.today).toBe(today);
    expect(res.body.current_week_days).toHaveLength(7);
    expect(res.body.previous_week_days).toHaveLength(7);
    const days = [...res.body.previous_week_days, ...res.body.current_week_days];
    // Today: Daily earns (1 + ½) / 2 = 0.75, Strength 0 → 0.75 of 2 = 38 %.
    expect(days.find((d: any) => d.date === today).percent).toBe(38);
    // Yesterday: only Daily is listed; one of its two blocks done → 50 %.
    expect(days.find((d: any) => d.date === yesterday).percent).toBe(50);
    const future = days.find((d: any) => d.date === day(1));
    if (future) expect(future).toMatchObject({ percent: null, future: true });

    const daily = res.body.workouts.find((w: any) => w.name === 'Daily');
    const strength = res.body.workouts.find((w: any) => w.name === 'Strength');
    // 30 Daily workouts, 0.75 + 0.5 earned.
    expect(daily.value).toEqual({ completed: 1.25, total: 30, percent: 4 });
    expect(strength.value).toEqual({ completed: 0, total: 5, percent: 0 });
    expect(res.body.week.total).toBeGreaterThan(0);
    expect(res.body.month.total).toBeGreaterThan(0);

    // Strength has a weekday, so it reads before the every-day workout; the superseded
    // version's "daily " is the same series, and the Draft's workout is not one.
    // The window is the last `TREND_MONTHS` (3) calendar months, so on the 1st of a month it
    // spans only the two months before it: at least 8 Monday weeks, never 11.
    expect(res.body.trend.buckets.length).toBeGreaterThanOrEqual(8);
    expect(res.body.day).toEqual(expect.objectContaining({ total: expect.any(Number) }));
    expect(res.body.trend.series.map((s: any) => s.name)).toEqual(['Strength', 'Daily']);
    expect(res.body.workouts.map((w: any) => w.name)).not.toContain('Draft Only');
  });

  it('is not readable from another gym', async () => {
    await get(otherGymId, memberId).expect(404);
  });

  it('refuses a role without TRAINING access', async () => {
    await get(accountantGymId, memberId).expect(403);
  });

  it('requires authentication', async () => {
    await request.get(`/members/${memberId}/training-progress`).set('x-gym-id', gymId).expect(401);
  });
});
