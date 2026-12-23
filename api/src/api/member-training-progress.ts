import { Router, type Request, type Response, type NextFunction } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { gymToday, trainingWeekStart } from '../domain/workoutProgress';
import { applySelections, loadWorkoutSelections } from './me-workout-selections';
import { trendBuckets } from '../domain/nutritionCompliance';
import { trainingComplianceDashboard, type ComplianceWorkout } from '../domain/trainingCompliance';

/**
 * #3575 — the **Progress** sub-tab of a Member's Training Plan section, mounted at
 * `/members/:memberId/training-progress` behind TRAINING access and the
 * `training.training_plans` flag. A read and nothing else: every figure is
 * `domain/trainingCompliance.ts`'s, over the member's own `workout_block_logs`
 * (what they marked done in My Training) and the plans that were in force.
 */
export const memberTrainingProgressRouter = Router({ mergeParams: true });

/**
 * The plans in force over the dashboard's history: the active one, and every completed one
 * with an `end_date` (supersession and version publishing always write it, #2573/#1969),
 * each assigned to the member. A Draft or a cancelled plan was never in force.
 */
const PLANS_IN_FORCE_SQL = `(tp.status = 'active' OR (tp.status = 'completed' AND tp.end_date IS NOT NULL))`;

memberTrainingProgressRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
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
    // The trend's first bucket is the earliest date any figure reads (it precedes the previous
    // week's Monday and the 30-day workout window).
    const from = trendBuckets(today)[0].from;
    const { rows: blocks } = await db.query(
      `SELECT w.id AS workout_id, w.name, w.position, w.scheduled_weekday, w.numbered_day, wb.id AS block_id,
              DATE_FORMAT(tp.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(tp.end_date, '%Y-%m-%d') AS end_date
       FROM training_plans tp
       JOIN workouts w ON w.training_plan_id = tp.id AND w.deleted_at IS NULL
       LEFT JOIN workout_blocks wb ON wb.workout_id = w.id AND wb.deleted_at IS NULL
       WHERE tp.gym_id = ? AND tp.member_id = ? AND ${PLANS_IN_FORCE_SQL}
         AND (tp.end_date IS NULL OR tp.end_date >= ?)
         AND EXISTS (SELECT 1 FROM member_training_plans mtp
                     WHERE mtp.training_plan_id = tp.id AND mtp.status IN ('active', 'completed'))
       ORDER BY tp.id, w.position, w.id, wb.id`,
      [gymId, memberId, from],
    );
    const byWorkout = new Map<number, ComplianceWorkout>();
    for (const r of blocks as any[]) {
      const w = byWorkout.get(r.workout_id) ?? {
        id: r.workout_id, name: String(r.name ?? ''), position: Number(r.position ?? 0),
        weekday: r.scheduled_weekday === null ? null : Number(r.scheduled_weekday),
        numberedDay: r.numbered_day ?? null,
        blockIds: [] as number[], startDate: r.start_date ?? null, endDate: r.end_date ?? null,
      };
      if (r.block_id != null) w.blockIds.push(r.block_id);
      byWorkout.set(r.workout_id, w);
    }
    // #4719: a numbered workout counts by whole weeks, so the logs start on the window's first Monday.
    const logsFrom = trainingWeekStart(from);
    applySelections(byWorkout.values(), await loadWorkoutSelections(gymId, memberId, logsFrom, today));
    const { rows: logs } = await db.query(
      `SELECT workout_block_id, DATE_FORMAT(logged_date, '%Y-%m-%d') AS d, level FROM workout_block_logs
       WHERE gym_id = ? AND member_id = ? AND logged_date BETWEEN ? AND ?`,
      [gymId, memberId, logsFrom, today],
    );
    res.json(trainingComplianceDashboard(
      [...byWorkout.values()],
      (logs as any[]).map((l) => ({ blockId: l.workout_block_id, date: l.d, level: l.level })),
      today,
    ));
  } catch (err) { next(err); }
});
