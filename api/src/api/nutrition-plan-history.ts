import { db } from '../infra/db';
import { type SupportedLocale } from '../infra/locale';
import { localizedGoalColumn } from '../domain/nutritionGoalTranslations';
import { type ComplianceMeal } from '../domain/nutritionCompliance';

/**
 * #1580/#1957 — the assignments of a Member that have been in force (active, or completed
 * with an `end_date`), and their meals, read once for My Nutrition (`/me`) and for the staff
 * Progress dashboard (#3574), so the two count the same meals.
 */
const PLANS_IN_FORCE_SQL = `(p.status = 'active' OR (p.status = 'completed' AND p.end_date IS NOT NULL))`;

const MEALS_FROM_SQL = `FROM member_nutrition_plans p
     JOIN member_nutrition_plan_days d ON d.member_nutrition_plan_id = p.id AND d.gym_id = p.gym_id
     JOIN member_nutrition_plan_meals m ON m.member_nutrition_plan_day_id = d.id AND m.gym_id = p.gym_id
     WHERE p.gym_id = ? AND p.member_id = ? AND ${PLANS_IN_FORCE_SQL}`;

/** Each meal with its assignment's inclusive date range: a date's meals are those of the assignment effective on it. */
export async function planMeals(gymId: string, memberId: number): Promise<{ id: number; weekday: number; from: string | null; to: string | null; plan: number }[]> {
  const { rows } = await db.query(
    `SELECT m.id, d.weekday, p.id AS plan_id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS to_date
     ${MEALS_FROM_SQL}`,
    [gymId, memberId],
  );
  return (rows as any[]).map((r) => ({ id: r.id, weekday: Number(r.weekday), from: r.from_date, to: r.to_date, plan: r.plan_id }));
}

/** #3574: the same meals, each with the Base Meal it is grouped under (localized name, Cordel's order). */
export async function planComplianceMeals(gymId: string, memberId: number, locale: SupportedLocale): Promise<ComplianceMeal[]> {
  const { rows } = await db.query(
    `SELECT m.id, d.weekday, p.id AS plan_id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS to_date,
            m.base_meal_id, m.meal_type, bm.position AS meal_position,
            ${localizedGoalColumn('name', 'bm', locale, 'base_meal')} AS meal_name
     FROM member_nutrition_plans p
     JOIN member_nutrition_plan_days d ON d.member_nutrition_plan_id = p.id AND d.gym_id = p.gym_id
     JOIN member_nutrition_plan_meals m ON m.member_nutrition_plan_day_id = d.id AND m.gym_id = p.gym_id
     LEFT JOIN base_meals bm ON bm.id = m.base_meal_id
     WHERE p.gym_id = ? AND p.member_id = ? AND ${PLANS_IN_FORCE_SQL}`,
    [gymId, memberId],
  );
  return (rows as any[]).map((r) => ({
    id: r.id, weekday: Number(r.weekday), from: r.from_date, to: r.to_date, plan: r.plan_id,
    key: r.base_meal_id != null ? String(r.base_meal_id) : `type:${r.meal_type ?? ''}`,
    name: r.meal_name ?? r.meal_type ?? '',
    position: Number(r.meal_position ?? Number.MAX_SAFE_INTEGER),
  }));
}

/**
 * #2338: the assignments in force, ranked as `GET /me/nutrition-plan` picks the one it shows
 * (newest `created_at` first, `LIMIT 1`): on a date with several, only the highest `order` counts.
 */
export async function planWindows(gymId: string, memberId: number): Promise<{ id: number; order: number; from: string | null; to: string | null }[]> {
  const { rows } = await db.query(
    `SELECT id, DATE_FORMAT(start_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS to_date
     FROM member_nutrition_plans p
     WHERE gym_id = ? AND member_id = ? AND ${PLANS_IN_FORCE_SQL}
     ORDER BY created_at ASC, id ASC`,
    [gymId, memberId],
  );
  return (rows as any[]).map((r, i) => ({ id: r.id, order: i, from: r.from_date, to: r.to_date }));
}
