import { Router, type Request, type Response, type NextFunction } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { getRequestLocale } from '../infra/locale';
import { gymToday } from '../domain/workoutProgress';
import { nutritionComplianceDashboard, trendBuckets } from '../domain/nutritionCompliance';
import { planComplianceMeals, planWindows } from './nutrition-plan-history';

/**
 * #3574 — the **Progress** sub-tab of a Member's Nutrition Plan section, mounted at
 * `/members/:memberId/nutrition-progress` behind NUTRITION access and the
 * `nutrition.nutrition_plans` flag. A read and nothing else: every figure is
 * `domain/nutritionCompliance.ts`'s, over the member's own `nutrition_logs`
 * (what they marked done in My Nutrition) and the assignments that were in force.
 */
export const memberNutritionProgressRouter = Router({ mergeParams: true });

memberNutritionProgressRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const memberId = Number((req.params as any).memberId);
    if (!Number.isInteger(memberId) || memberId < 1) return res.status(404).json({ error: 'Member not found' });
    const { rows: members } = await db.query(
      'SELECT m.id, g.time_zone FROM members m JOIN gyms g ON g.id = m.gym_id WHERE m.id = ? AND m.gym_id = ?',
      [memberId, gymId],
    );
    if (members.length === 0) return res.status(404).json({ error: 'Member not found' });
    const today = gymToday(new Date(), members[0].time_zone ?? 'Europe/Madrid');
    // The earliest date any figure reads is the trend's first bucket (the first Monday of the month
    // two months before this one), always before the previous week's Monday and the 30-day meal window.
    const from = trendBuckets(today)[0].from;
    const meals = await planComplianceMeals(gymId, memberId, getRequestLocale(req));
    const { rows: logs } = await db.query(
      `SELECT meal_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS d FROM nutrition_logs
       WHERE gym_id = ? AND member_id = ? AND logged_date BETWEEN ? AND ?`,
      [gymId, memberId, from, today],
    );
    res.json(nutritionComplianceDashboard(
      meals,
      (logs as any[]).map((l) => ({ mealId: l.meal_id, date: l.d, level: l.level })),
      today,
      await planWindows(gymId, memberId),
    ));
  } catch (err) { next(err); }
});
