import { assignableWorkoutTemplateScope } from '../domain/assignableWorkoutTemplate';
import { parseWorkoutDayInput, workoutDayOrAllDays, type WorkoutDay } from '../domain/workoutDay';
import type { Tx } from '../infra/db';

/**
 * #4730: the whole workout list of a Training Plan Template, saved with its own
 * fields in the one `PUT /:id` transaction. Shared by the gym router and
 * Cordel's; each hands in its owner (`null` = Base).
 *
 * The list is the template's state after the save, in order: an entry with an
 * `id` keeps that link and re-days it, an entry without one adds a link, and a
 * stored link the list does not name is removed.
 */
export type TemplateWorkoutInput = { id: number | null; workoutTemplateId: number | null } & WorkoutDay;

export type TemplateWorkoutsInput =
  | { kind: 'absent' }
  | { kind: 'error'; error: string }
  | { kind: 'value'; workouts: TemplateWorkoutInput[] };

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
export const MAX_TEMPLATE_WORKOUTS = 200;

export function parseTemplateWorkoutsInput(body: Record<string, unknown> | null | undefined): TemplateWorkoutsInput {
  if (!body || !('workouts' in body)) return { kind: 'absent' };
  const raw = body.workouts;
  if (!Array.isArray(raw)) return { kind: 'error', error: 'workouts must be an array' };
  if (raw.length > MAX_TEMPLATE_WORKOUTS) {
    return { kind: 'error', error: `workouts may hold at most ${MAX_TEMPLATE_WORKOUTS} entries` };
  }
  const workouts: TemplateWorkoutInput[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { kind: 'error', error: 'each workout must be an object' };
    const id = item.id ?? null;
    const workoutTemplateId = item.workout_template_id ?? null;
    if (id === null ? !isId(workoutTemplateId) : !isId(id)) {
      return { kind: 'error', error: 'each workout needs the id of an existing link or a workout_template_id' };
    }
    if (id !== null) {
      if (seen.has(id)) return { kind: 'error', error: 'a workout is listed twice' };
      seen.add(id);
    }
    const day = parseWorkoutDayInput(item);
    if (day.kind === 'error') return day;
    workouts.push({ id, workoutTemplateId: id === null ? workoutTemplateId : null, ...workoutDayOrAllDays(day) });
  }
  return { kind: 'value', workouts };
}

/** A list the template cannot take; thrown inside the transaction, so nothing of the save is kept. */
export class TemplateWorkoutsError extends Error {
  constructor(readonly status: 400 | 409, readonly code: string, message: string) { super(message); }
}

/** What changed, for the audit trail the single-link routes also write. */
export interface TemplateWorkoutChanges { created: number[]; updated: number[]; deleted: number[] }

/** Runs after the template's own UPDATE, whose row lock serialises two saves of one template. */
export async function saveTemplateWorkoutsTx(
  tx: Tx, templateId: number | string, gymId: string | null, workouts: TemplateWorkoutInput[],
): Promise<TemplateWorkoutChanges> {
  const { rows } = await tx.query(
    `SELECT id, position, scheduled_weekday, numbered_day FROM training_plan_template_workouts
      WHERE training_plan_template_id = ? FOR UPDATE`,
    [templateId],
  );
  const stored = new Map<number, any>(rows.map((r: any) => [Number(r.id), r]));
  if (workouts.some((w) => w.id !== null && !stored.has(w.id))) {
    throw new TemplateWorkoutsError(409, 'workouts_changed',
      'A workout of this template was removed in the meantime. Cancel and edit the template again.');
  }

  // #4729: only new links are judged; an existing one stays whatever became of its workout.
  const added = [...new Set(workouts.filter((w) => w.id === null).map((w) => w.workoutTemplateId as number))];
  if (added.length > 0) {
    const scope = assignableWorkoutTemplateScope('wt', gymId);
    const { rows: ok } = await tx.query(
      `SELECT wt.id FROM workout_templates wt WHERE wt.id IN (${added.map(() => '?').join(', ')}) AND ${scope.sql}`,
      [...added, ...scope.params],
    );
    if (ok.length !== added.length) {
      throw new TemplateWorkoutsError(400, 'workout_not_assignable', gymId === null
        ? 'workout_template_id is not an active base workout template'
        : 'workout_template_id is not an active workout template of this gym');
    }
  }

  const kept = new Set(workouts.map((w) => w.id));
  const changes: TemplateWorkoutChanges = { created: [], updated: [], deleted: [...stored.keys()].filter((id) => !kept.has(id)) };
  for (const id of changes.deleted) {
    await tx.query('DELETE FROM training_plan_template_workouts WHERE id = ? AND training_plan_template_id = ?', [id, templateId]);
  }
  // (template, position) is unique: move the kept links out of the way before numbering them.
  await tx.query(
    'UPDATE training_plan_template_workouts SET position = position + 1000000 WHERE training_plan_template_id = ? ORDER BY position DESC',
    [templateId],
  );
  for (const [i, w] of workouts.entries()) {
    const position = i + 1;
    if (w.id === null) {
      const { insertId } = await tx.query(
        `INSERT INTO training_plan_template_workouts
           (gym_id, training_plan_template_id, workout_template_id, position, scheduled_weekday, numbered_day)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [gymId, templateId, w.workoutTemplateId, position, w.scheduled_weekday, w.numbered_day],
      );
      changes.created.push(insertId);
      continue;
    }
    await tx.query(
      `UPDATE training_plan_template_workouts SET position = ?, scheduled_weekday = ?, numbered_day = ?
        WHERE id = ? AND training_plan_template_id = ?`,
      [position, w.scheduled_weekday, w.numbered_day, w.id, templateId],
    );
    const was = stored.get(w.id);
    if (was.position !== position || was.scheduled_weekday !== w.scheduled_weekday || was.numbered_day !== w.numbered_day) {
      changes.updated.push(w.id);
    }
  }
  return changes;
}
