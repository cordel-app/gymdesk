// #3574: GET /members/:memberId/nutrition-progress — the staff Nutrition Progress sub-tab.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let accountantGymId: string;
let otherGymId: string;
let memberId: number;

const today = DateTime.now().setZone('Europe/Madrid').toISODate() as string;
const yesterday = DateTime.fromISO(today).minus({ days: 1 }).toISODate() as string;
const tomorrow = DateTime.fromISO(today).plus({ days: 1 }).toISODate() as string;
// The nutrition plan's day numbering: 0=Monday … 6=Sunday (7 = every day).
const weekdayOf = (d: string) => DateTime.fromISO(d, { zone: 'UTC' }).weekday - 1;

async function baseMealId(slug: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM base_meals WHERE slug = ?', [slug]);
  return rows[0].id;
}

async function addMeal(planId: number, weekday: number, mealSlug: string): Promise<number> {
  const { insertId: dayId } = await db.query(
    'INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday) VALUES (?, ?, ?)', [gymId, planId, weekday]);
  const { insertId } = await db.query(
    `INSERT INTO member_nutrition_plan_meals (gym_id, member_nutrition_plan_day_id, display_name, meal_type, base_meal_id)
     VALUES (?, ?, 'Meal', ?, ?)`,
    [gymId, dayId, mealSlug, await baseMealId(mealSlug)],
  );
  return insertId;
}

const get = (gid: string, mid: number) =>
  request.get(`/members/${mid}/nutrition-progress`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);

beforeAll(async () => {
  gymId = await createTestGym('Nutrition Progress Gym');
  await createTestMembership(gymId, 'admin');
  accountantGymId = await createTestGym('Nutrition Progress Accountant Gym');
  await createTestMembership(accountantGymId, 'accountant');
  otherGymId = await createTestGym('Nutrition Progress Other Gym');
  await createTestMembership(otherGymId, 'admin');

  memberId = (await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Progress Member', ?)`, [gymId, `np-${Date.now()}@test.com`])).insertId;
  const { insertId: planId } = await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status) VALUES (?, ?, 'Plan', 'active')`, [gymId, memberId]);
  const breakfast = await addMeal(planId, 7, 'breakfast');
  await addMeal(planId, weekdayOf(today), 'lunch');
  await db.query(
    `INSERT INTO nutrition_logs (gym_id, member_id, meal_id, logged_date, level) VALUES (?, ?, ?, ?, 'done'), (?, ?, ?, ?, 'partial')`,
    [gymId, memberId, breakfast, today, gymId, memberId, breakfast, yesterday],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /members/:memberId/nutrition-progress', () => {
  it('reports daily, weekly, monthly and per-meal compliance from the member\'s logs', async () => {
    const res = await get(gymId, memberId).expect(200);
    const days = [...res.body.previous_week_days, ...res.body.current_week_days];
    expect(res.body.current_week_days).toHaveLength(7);
    expect(res.body.previous_week_days).toHaveLength(7);
    // Today: breakfast done, lunch not → 50 %. Yesterday: breakfast partially done → 50 %.
    expect(days.find((d: any) => d.date === today).percent).toBe(50);
    expect(days.find((d: any) => d.date === yesterday).percent).toBe(50);
    const future = days.find((d: any) => d.date === tomorrow);
    if (future) expect(future).toMatchObject({ percent: null, future: true });

    const byName = Object.fromEntries(res.body.meals.map((m: any) => [m.key, m.value]));
    const breakfast = res.body.meals.find((m: any) => m.name === 'Breakfast');
    const lunch = res.body.meals.find((m: any) => m.name === 'Lunch');
    expect(Object.keys(byName)).toHaveLength(2);
    // 30 breakfasts, 1.5 earned.
    expect(breakfast.value).toEqual({ completed: 1.5, total: 30, percent: 5 });
    expect(lunch.value.percent).toBe(0);
    expect(res.body.week.total).toBeGreaterThan(0);
    expect(res.body.month.completed).toBe(today.slice(0, 7) === yesterday.slice(0, 7) ? 1.5 : 1);
    // The window is the last `TREND_MONTHS` (3) calendar months, so on the 1st of a month it
    // spans only the two months before it: at least 8 Monday weeks, never 11.
    expect(res.body.trend.buckets.length).toBeGreaterThanOrEqual(8);
    expect(res.body.day).toEqual(expect.objectContaining({ total: expect.any(Number) }));
    expect(res.body.trend.series.map((s: any) => s.name)).toEqual(['Breakfast', 'Lunch']);
  });

  it('is not readable from another gym', async () => {
    await get(otherGymId, memberId).expect(404);
  });

  it('refuses a role without NUTRITION access', async () => {
    await get(accountantGymId, memberId).expect(403);
  });

  it('requires authentication', async () => {
    await request.get(`/members/${memberId}/nutrition-progress`).set('x-gym-id', gymId).expect(401);
  });
});
