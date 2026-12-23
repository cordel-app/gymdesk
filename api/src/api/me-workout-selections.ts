import { Router, type Request, type Response, type NextFunction } from 'express';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import {
  isNumbered, numberedInWeek, numberedWeekCredit, trainingWeekStart, workoutCreditFrom, type Completed, type WorkoutDef,
} from '../domain/workoutProgress';
import { resolveMemberId } from './me';

/**
 * #4719 — which numbered workout (Day 1 … Day 7) a member does on a date, mounted at
 * `/me/workout-selections`. One per plan and date, and one unstarted per plan and week.
 *
 * The rules live here and nowhere else:
 *  - a selection with no recorded progress is changed or cleared freely, and the row it
 *    replaces is hard-deleted, on that date and on any other date of the same week;
 *  - progress is any `workout_block_logs` (Fully or Partially Done) or `exercise_logs` row
 *    of that workout on that date; from then on that date's selection is fixed (409);
 *  - a numbered workout is logged only on a date it is selected for
 *    (`assertNumberedWorkoutSelectedTx()`, called by the two log routes).
 *
 * Every write takes the member's row lock first, so a log and a switch cannot interleave.
 */
export const meWorkoutSelectionsRouter = Router();

meWorkoutSelectionsRouter.use(
  requireRole('member'),
  requireFeatureEnabled('training'),
  requireFeatureEnabled('member_web.my_products'),
);

type Exec = Pick<Tx, 'query'>;

function validDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function fail(status: number, message: string, code?: string): never {
  throw Object.assign(new Error(message), { status, code });
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const lockMember = (tx: Tx, gymId: string, memberId: number) =>
  tx.query('SELECT id FROM members WHERE id = ? AND gym_id = ? FOR UPDATE', [memberId, gymId]);

/** Whether the member recorded anything of a workout on a date; a block or exercise removed since still counts. */
async function hasProgress(exec: Exec, gymId: string, memberId: number, workoutId: number, date: string): Promise<boolean> {
  const { rows } = await exec.query(
    `SELECT 1 FROM workout_block_logs l JOIN workout_blocks b ON b.id = l.workout_block_id
      WHERE l.gym_id = ? AND l.member_id = ? AND l.logged_date = ? AND b.workout_id = ?
     UNION ALL
     SELECT 1 FROM exercise_logs l JOIN workout_exercises we ON we.id = l.workout_exercise_id
      JOIN workout_blocks b ON b.id = we.workout_block_id
      WHERE l.gym_id = ? AND l.member_id = ? AND l.logged_date = ? AND b.workout_id = ?
     LIMIT 1`,
    [gymId, memberId, date, workoutId, gymId, memberId, date, workoutId],
  );
  return rows.length > 0;
}

/** 409 unless a numbered workout is the one selected for the date; a workout of any other day passes. */
export async function assertNumberedWorkoutSelectedTx(
  tx: Tx, args: { gymId: string; memberId: number; workoutId: number; numberedDay: number | null; date: string },
): Promise<void> {
  if (args.numberedDay === null) return;
  await lockMember(tx, args.gymId, args.memberId);
  const { rows } = await tx.query(
    'SELECT 1 FROM member_workout_selections WHERE gym_id = ? AND member_id = ? AND workout_id = ? AND selected_date = ?',
    [args.gymId, args.memberId, args.workoutId, args.date],
  );
  if (rows.length === 0) fail(409, 'Select this workout for the day before recording it', 'workout_not_selected');
}

export interface SelectionRow { training_plan_id: number; workout_id: number; date: string }

/** The member's selections in a range, of workouts that are still in their plan and still numbered. */
export async function loadWorkoutSelections(gymId: string, memberId: number, from: string, to: string): Promise<SelectionRow[]> {
  const { rows } = await db.query(
    `SELECT s.training_plan_id, s.workout_id, DATE_FORMAT(s.selected_date, '%Y-%m-%d') AS date
       FROM member_workout_selections s
       JOIN workouts w ON w.id = s.workout_id AND w.deleted_at IS NULL AND w.numbered_day IS NOT NULL
      WHERE s.gym_id = ? AND s.member_id = ? AND s.selected_date BETWEEN ? AND ?
      ORDER BY s.selected_date, s.id`,
    [gymId, memberId, from, to],
  );
  return rows as SelectionRow[];
}

/** Writes each selection's date onto the workout it names, as `workoutListedOn()` reads it. */
export function applySelections(workouts: Iterable<WorkoutDef>, selections: SelectionRow[]): void {
  for (const w of workouts) {
    if (isNumbered(w)) w.selectedDates = selections.filter((s) => s.workout_id === w.id).map((s) => s.date);
  }
}

export interface PlannedWorkout extends WorkoutDef { planId: number; position: number }

/**
 * What My Training needs to offer the numbered workouts of the selected date's week: each
 * plan's options with their week's state, the selection of every day of that week, and the
 * numbered workouts still missing once something was completed in it — the reason a week
 * can be under 100 % while every day shown is complete.
 */
export async function numberedWorkoutsView(
  args: { gymId: string; memberId: number; workouts: PlannedWorkout[]; logs: Completed[]; selections: SelectionRow[]; selected: string; today: string; weekCompleted: number },
) {
  const { gymId, memberId, workouts, logs, selected, today } = args;
  const weekStart = trainingWeekStart(selected);
  const weekEnd = addDays(weekStart, 6);
  const creditOn = workoutCreditFrom(logs);
  const options = workouts
    .filter((w) => numberedInWeek(w, weekStart, today))
    .sort((a, b) => Number(a.numberedDay) - Number(b.numberedDay) || a.position - b.position || a.id - b.id)
    .map((w) => {
      const credit = numberedWeekCredit(w, weekStart, creditOn);
      return { workout: w, view: { workout_id: w.id, numbered_day: Number(w.numberedDay), percent: Math.round(credit * 100), done: credit >= 1 } };
    });
  const selections = args.selections.filter((s) => s.date >= weekStart && s.date <= weekEnd);
  const plans = [];
  for (const planId of new Set(options.map((o) => o.workout.planId))) {
    const own = options.filter((o) => o.workout.planId === planId);
    const { startDate, endDate } = own[0].workout;
    if ((startDate && selected < startDate) || (endDate && selected > endDate)) continue;
    const current = selections.find((s) => s.training_plan_id === planId && s.date === selected) ?? null;
    plans.push({
      training_plan_id: planId,
      selected_workout_id: current?.workout_id ?? null,
      locked: current !== null && await hasProgress(db, gymId, memberId, current.workout_id, selected),
      options: own.map((o) => o.view),
    });
  }
  return {
    week_start: weekStart,
    week_end: weekEnd,
    plans,
    selections,
    missing: args.weekCompleted > 0
      ? options.filter((o) => !o.view.done).map((o) => ({
        training_plan_id: o.workout.planId, workout_id: o.workout.id, numbered_day: o.view.numbered_day,
      }))
      : [],
  };
}

/** Selects (or, with `workout_id: null`, clears) the numbered workout of one plan for one date. */
meWorkoutSelectionsRouter.put('/', async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { date } = req.body;
  const planId = Number(req.body.training_plan_id);
  const workoutId = req.body.workout_id === null ? null : Number(req.body.workout_id);
  if (!validDate(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  if (!Number.isInteger(planId) || planId < 1) return res.status(400).json({ error: 'training_plan_id is required' });
  if (workoutId !== null && (!Number.isInteger(workoutId) || workoutId < 1)) {
    return res.status(400).json({ error: 'workout_id must be a workout of the plan, or null' });
  }
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    await db.transaction(async (tx) => {
      await lockMember(tx, gymId, memberId);
      const { rows: plans } = await tx.query(
        `SELECT tp.id FROM training_plans tp
          WHERE tp.id = ? AND tp.gym_id = ? AND tp.member_id = ? AND tp.status = 'active'
            AND (tp.start_date IS NULL OR tp.start_date <= ?) AND (tp.end_date IS NULL OR tp.end_date >= ?)
            AND EXISTS (SELECT 1 FROM member_training_plans mtp WHERE mtp.training_plan_id = tp.id AND mtp.status = 'active')`,
        [planId, gymId, memberId, date, date],
      );
      if (plans.length === 0) fail(404, 'Training plan not found');
      if (workoutId !== null) {
        const { rows: target } = await tx.query(
          'SELECT 1 FROM workouts WHERE id = ? AND training_plan_id = ? AND gym_id = ? AND numbered_day IS NOT NULL AND deleted_at IS NULL',
          [workoutId, planId, gymId],
        );
        if (target.length === 0) fail(404, 'Workout not found');
      }
      const week = trainingWeekStart(date);
      const { rows: existing } = await tx.query(
        `SELECT s.id, s.workout_id, DATE_FORMAT(s.selected_date, '%Y-%m-%d') AS date,
                (w.deleted_at IS NULL AND w.numbered_day IS NOT NULL) AS offered
           FROM member_workout_selections s JOIN workouts w ON w.id = s.workout_id
          WHERE s.gym_id = ? AND s.member_id = ? AND s.training_plan_id = ? AND s.selected_date BETWEEN ? AND ?`,
        [gymId, memberId, planId, week, addDays(week, 6)],
      );
      for (const row of existing) {
        if (row.date === date && row.workout_id === workoutId) continue;
        const started = await hasProgress(tx, gymId, memberId, row.workout_id, row.date);
        // A workout staff removed from the plan no longer holds the day; its logs stay.
        if (started && row.date === date && Number(row.offered) === 1) {
          fail(409, 'This workout already has recorded progress, so the day keeps it', 'selection_locked');
        }
        // Clearing a day leaves the week's other days alone; choosing a workout abandons the unstarted one.
        if (row.date === date || (!started && workoutId !== null)) {
          await tx.query('DELETE FROM member_workout_selections WHERE id = ? AND gym_id = ?', [row.id, gymId]);
        }
      }
      if (workoutId !== null && !existing.some((r) => r.date === date && r.workout_id === workoutId)) {
        await tx.query(
          'INSERT INTO member_workout_selections (gym_id, member_id, training_plan_id, workout_id, selected_date) VALUES (?, ?, ?, ?, ?)',
          [gymId, memberId, planId, workoutId, date],
        );
      }
    });
    res.json({ training_plan_id: planId, date, workout_id: workoutId });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    next(err);
  }
});
