import express from 'express';
import { BLOCK_TYPE_MAX_EXERCISES, parseBlockBody, parseExerciseItemBody } from '../domain/assignedWorkoutInput';
import { TRAINING_CONTENT_COLUMNS } from '../domain/assignedPlanContent';
import { assignableWorkoutTemplateScope } from '../domain/assignableWorkoutTemplate';
import { parseWorkoutDayInput, workoutDayOrAllDays } from '../domain/workoutDay';
import {
  parseWorkoutTranslations, withWorkoutTranslations, workoutTranslationColumns, writeWorkoutTranslations,
} from '../domain/workoutTranslations';
import { BASE_LOCALE } from '../infra/locale';
import type { Tx } from '../infra/db';
import { isEndedPlan } from './training-plan-activation';

/**
 * #4731: the whole workout tree of an Assigned Training Plan, saved with the plan's own
 * fields in the one `PUT /members/:memberId/training-plans/:planId` transaction.
 *
 * `workouts` is the plan's state after the save, in order. At each level an entry with an `id`
 * keeps that row (so the member's logs keep pointing at it), an entry without one is created,
 * and a stored row the list does not name is removed. Only rows that differ are written.
 * A `null` field may be omitted, but `blocks` and `exercises` may not: a client that forgot
 * them would otherwise empty the workout.
 */
type Fields = Record<string, unknown>;
interface ExerciseInput { id: number | null; exerciseId: number; fields: Fields }
interface BlockInput { id: number | null; fields: Fields & { type: string }; exercises: ExerciseInput[] }
interface WorkoutInput {
  id: number | null;
  /** The Workout Template a new workout was copied from; it must be one the gym may assign. */
  workoutTemplateId: number | null;
  fields: Fields;
  translations: ReturnType<typeof parseWorkoutTranslations>;
  blocks: BlockInput[];
}

export type PlanTreeInput =
  | { kind: 'absent' }
  | { kind: 'error'; error: string }
  | { kind: 'value'; workouts: WorkoutInput[] };

/** A tree the plan cannot take; thrown inside the transaction, so nothing of the save is kept. */
export class PlanTreeError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 422, readonly code: string, message: string) { super(message); }
}

/** The workouts that changed (a change to a block or an exercise counts), for the audit trail. */
export interface PlanTreeChanges { created: number[]; updated: number[]; deleted: number[] }

/** Mounted in `app.ts` before the global `express.json()`, for this one route. */
export const TRAINING_PLAN_SAVE_PATH = /^\/members\/[^/]+\/training-plans\/[^/]+\/?$/;
export const trainingPlanSaveBodyParser = express.json({ limit: '1mb' });

const MAX_ENTRIES = 200;
const MAX_UINT = 4294967295;
const MAX_DECIMAL = 99999999.99;
const TEXT_LIMITS: Record<string, number> = { name: 200, tempo: 40, unit: 20 };
const DECIMALS = new Set(['target_value', 'min_value', 'max_value']);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

class InputError extends Error {}

function entries(raw: unknown, label: string): any[] {
  if (!Array.isArray(raw)) throw new InputError(`${label} must be an array`);
  if (raw.length > MAX_ENTRIES) throw new InputError(`${label} may hold at most ${MAX_ENTRIES} entries`);
  if (raw.some((item) => !item || typeof item !== 'object')) throw new InputError(`each entry of ${label} must be an object`);
  return raw;
}

function entryId(item: any, seen: Set<number>, label: string): number | null {
  if (item.id == null) return null;
  if (!isId(item.id)) throw new InputError(`the id of an entry of ${label} must be a positive integer`);
  if (seen.has(item.id)) throw new InputError(`an entry of ${label} is listed twice`);
  seen.add(item.id);
  return item.id;
}

function assertTexts(item: any, keys: string[]): void {
  for (const key of keys) {
    if (item[key] != null && typeof item[key] !== 'string') throw new InputError(`${key} must be a string`);
  }
}

/** What the columns can hold, so a value they cannot is a 400 and not a database error. */
function checkFields(fields: Fields): void {
  for (const [column, value] of Object.entries(fields)) {
    if (typeof value === 'number') {
      const max = DECIMALS.has(column) ? MAX_DECIMAL : MAX_UINT;
      if (!Number.isFinite(value) || value < 0 || value > max || (!DECIMALS.has(column) && !Number.isInteger(value))) {
        throw new InputError(`${column} is not a valid number`);
      }
    } else if (typeof value === 'string' && value.length > (TEXT_LIMITS[column] ?? Infinity)) {
      throw new InputError(`${column} may hold at most ${TEXT_LIMITS[column]} characters`);
    }
  }
}

export function parsePlanTreeInput(body: Record<string, unknown> | null | undefined): PlanTreeInput {
  if (!body || !('workouts' in body)) return { kind: 'absent' };
  const seen = { workouts: new Set<number>(), blocks: new Set<number>(), exercises: new Set<number>() };
  try {
    const workouts = entries(body.workouts, 'workouts').map((w): WorkoutInput => {
      if (typeof w.name !== 'string' || !w.name.trim()) throw new InputError('each workout needs a name');
      assertTexts(w, ['description']);
      const day = parseWorkoutDayInput(w);
      if (day.kind === 'error') throw new InputError(day.error);
      const translations = parseWorkoutTranslations(w);
      if (translations.error) throw new InputError(translations.error);
      if (w.workout_template_id != null && !isId(w.workout_template_id)) {
        throw new InputError('workout_template_id must be a positive integer');
      }
      const id = entryId(w, seen.workouts, 'workouts');
      const fields: Fields = {
        name: w.name.trim(),
        description: w.description?.trim() ? w.description : null,
        ...workoutDayOrAllDays(day),
      };
      checkFields(fields);
      return {
        id, fields, translations,
        workoutTemplateId: id === null ? w.workout_template_id ?? null : null,
        blocks: entries(w.blocks, 'blocks').map((b): BlockInput => {
          assertTexts(b, ['name', 'description', 'notes', 'result_unit']);
          const block = parseBlockBody(b);
          if (typeof block === 'string') throw new InputError(block);
          checkFields(block);
          return {
            id: entryId(b, seen.blocks, 'blocks'),
            fields: block,
            exercises: entries(b.exercises, 'exercises').map((ex): ExerciseInput => {
              assertTexts(ex, ['tempo', 'notes', 'unit']);
              const parsed = parseExerciseItemBody(ex);
              if (typeof parsed === 'string') throw new InputError(parsed);
              const { exercise_id: exerciseId, ...exerciseFields } = parsed;
              checkFields(exerciseFields);
              return { id: entryId(ex, seen.exercises, 'exercises'), exerciseId, fields: exerciseFields };
            }),
          };
        }),
      };
    });
    return { kind: 'value', workouts };
  } catch (err) {
    if (err instanceof InputError) return { kind: 'error', error: err.message };
    throw err;
  }
}

/** Stored against requested: a DECIMAL arrives as a string, a BOOLEAN as 0/1, a blank text is no text. */
function sameValue(stored: unknown, next: unknown): boolean {
  const a = stored === '' || stored === undefined ? null : stored;
  const b = next === '' || next === undefined ? null : next;
  if (a === null || b === null) return a === b;
  return typeof a === 'string' && typeof b === 'string' ? a === b : Number(a) === Number(b);
}

const sameMap = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const text = (m: Record<string, unknown>) => JSON.stringify(Object.entries(m)
    .map(([k, v]) => [k, v && typeof v === 'object' ? (v as any).description : v]).filter(([, v]) => v).sort());
  return text(a) === text(b);
};

interface Level { table: string; parentColumn: string; columns: readonly string[]; stampsActor: boolean }
const LEVELS = {
  workouts: { table: 'workouts', parentColumn: 'training_plan_id', columns: TRAINING_CONTENT_COLUMNS.workouts, stampsActor: false },
  blocks: { table: 'workout_blocks', parentColumn: 'workout_id', columns: TRAINING_CONTENT_COLUMNS.blocks, stampsActor: true },
  exercises: { table: 'workout_exercises', parentColumn: 'workout_block_id', columns: TRAINING_CONTENT_COLUMNS.exercises, stampsActor: true },
} satisfies Record<string, Level>;

interface Entry { id: number | null; parentId: number; fields: Fields }
interface Context { gymId: string; gymMembershipId: number | null; planId: number | string }

/**
 * Makes one level of the tree what `next` says, in order, and answers each entry's id, the
 * rows written and the parents they belong (or belonged) to. `stored` holds every row of the level, removed ones included: `(parent,
 * position)` is unique over them all, so a row in the way of 1…n is first moved past the end.
 */
async function saveLevel(tx: Tx, ctx: Context, level: Level, stored: any[], next: Entry[]) {
  const { table, parentColumn, columns } = level;
  const parents = new Set<number>();
  const changed = new Set<number>();
  const live = new Map<number, any>(stored.filter((r) => r.deleted_at === null).map((r) => [r.id, r]));

  const kept = new Set(next.map((e) => e.id));
  const removed = [...live.values()].filter((r) => !kept.has(r.id));
  for (const row of removed) {
    await tx.query(`UPDATE ${table} SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND gym_id = ?`, [row.id, ctx.gymId]);
    parents.add(row[parentColumn]);
  }

  const size = new Map<number, number>();
  const placed = next.map((e) => {
    const position = (size.get(e.parentId) ?? 0) + 1;
    size.set(e.parentId, position);
    return { ...e, position };
  });
  const target = new Map(placed.filter((e) => e.id !== null).map((e) => [e.id, e]));
  const end = new Map(size);
  for (const row of stored) end.set(row[parentColumn], Math.max(end.get(row[parentColumn]) ?? 0, row.position));
  for (const row of stored) {
    const parentId = row[parentColumn];
    const to = target.get(row.id);
    if (row.position > (size.get(parentId) ?? 0) || (to?.parentId === parentId && to?.position === row.position)) continue;
    end.set(parentId, end.get(parentId)! + 1);
    await tx.query(`UPDATE ${table} SET position = ? WHERE id = ? AND gym_id = ?`, [end.get(parentId), row.id, ctx.gymId]);
  }

  const ids: number[] = [];
  for (const { id, parentId, position, fields } of placed) {
    const values = columns.map((c) => fields[c] ?? null);
    if (id === null) {
      const names = ['gym_id', parentColumn, 'position', ...columns, ...(level.stampsActor ? ['modified_by_membership_id'] : [])];
      const { insertId } = await tx.query(
        `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
        [ctx.gymId, parentId, position, ...values, ...(level.stampsActor ? [ctx.gymMembershipId] : [])],
      );
      ids.push(insertId);
      parents.add(parentId);
      continue;
    }
    ids.push(id);
    const was = live.get(id);
    const moved = was.position !== position || was[parentColumn] !== parentId;
    if (!moved && columns.every((c) => sameValue(was[c], fields[c]))) continue;
    await tx.query(
      `UPDATE ${table} SET ${[parentColumn, 'position', ...columns].map((c) => `${c} = ?`).join(', ')}
         ${level.stampsActor ? ', modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?' : ''}
       WHERE id = ? AND gym_id = ?`,
      [parentId, position, ...values, ...(level.stampsActor ? [ctx.gymMembershipId] : []), id, ctx.gymId],
    );
    parents.add(parentId).add(was[parentColumn]);
    changed.add(id);
  }
  return { ids, parents, changed, removed: removed.map((r) => r.id as number) };
}

/** An entry's id must be a row of this plan that is still there; asked first, so nothing else misreads a stale tree. */
function assertStillThere(stored: any[], named: { id: number | null }[]): void {
  const live = new Set(stored.filter((r) => r.deleted_at === null).map((r) => r.id));
  if (named.some((e) => e.id !== null && !live.has(e.id))) {
    throw new PlanTreeError(409, 'workouts_changed',
      'Part of this plan was removed in the meantime. Cancel and edit the plan again.');
  }
}

const marks = (list: unknown[]) => list.map(() => '?').join(', ');

async function idSet(tx: Tx, sql: string, params: unknown[]): Promise<Set<number>> {
  const { rows } = await tx.query(sql, params);
  return new Set(rows.map((r: any) => Number(r.id)));
}

/** #4729: a workout is added only from a Workout Template the gym may assign, whatever the selector offered. */
async function assertTemplatesAssignable(tx: Tx, gymId: string, templateIds: number[]): Promise<void> {
  if (templateIds.length === 0) return;
  const scope = assignableWorkoutTemplateScope('wt', gymId);
  const ok = await idSet(tx,
    `SELECT wt.id FROM workout_templates wt WHERE wt.id IN (${marks(templateIds)}) AND ${scope.sql}`, [...templateIds, ...scope.params]);
  if (ok.size !== templateIds.length) {
    throw new PlanTreeError(400, 'workout_not_assignable', 'workout_template_id is not an active workout template of this gym');
  }
}

/**
 * The exercises a save may name: the gym's own, the ones the plan already holds and the ones of
 * the Workout Templates it adds (both may be Base Exercises). Answers which of them are Base.
 */
async function resolveExercises(
  tx: Tx, gymId: string, workouts: WorkoutInput[], storedExercises: any[], templateIds: number[],
): Promise<Set<number>> {
  const wanted = [...new Set(workouts.flatMap((w) => w.blocks.flatMap((b) => b.exercises.map((e) => e.exerciseId))))];
  if (wanted.length === 0) return new Set();
  const allowed = await idSet(tx, `SELECT id FROM exercises WHERE gym_id = ? AND id IN (${marks(wanted)})`, [gymId, ...wanted]);
  for (const row of storedExercises) if (row.deleted_at === null) allowed.add(row.base_exercise_id ?? row.exercise_id);
  if (templateIds.length > 0) {
    const fromTemplates = await idSet(tx,
      `SELECT DISTINCT COALESCE(e.base_exercise_id, e.exercise_id) AS id FROM workout_template_exercises e
         JOIN workout_template_blocks b ON b.id = e.workout_template_block_id AND b.deleted_at IS NULL
        WHERE b.workout_template_id IN (${marks(templateIds)}) AND e.deleted_at IS NULL`, templateIds);
    for (const id of fromTemplates) allowed.add(id);
  }
  if (wanted.some((id) => !allowed.has(id))) {
    throw new PlanTreeError(400, 'exercise_not_available', 'exercise_id does not belong to this gym');
  }
  return idSet(tx, `SELECT id FROM base_exercises WHERE id IN (${marks(wanted)})`, wanted);
}

async function assertResultTypes(tx: Tx, workouts: WorkoutInput[]): Promise<void> {
  const wanted = [...new Set(workouts.flatMap((w) => w.blocks.flatMap((b) => b.exercises.map((e) => e.fields.result_type_id))))]
    .filter((id) => id !== null);
  if (wanted.length === 0) return;
  const known = await idSet(tx, `SELECT id FROM result_types WHERE id IN (${marks(wanted)})`, wanted);
  if (known.size !== wanted.length) throw new PlanTreeError(400, 'unknown_result_type', 'result_type_id does not exist');
}

/** As the nested routes: a block at its type's limit takes no more exercises; one already over it is left alone. */
function assertBlockLimits(workouts: WorkoutInput[], storedExercises: any[]): void {
  const blockOf = new Map(storedExercises.map((r) => [r.id, r.workout_block_id]));
  for (const block of workouts.flatMap((w) => w.blocks)) {
    const max = BLOCK_TYPE_MAX_EXERCISES[block.fields.type];
    const gains = block.exercises.some((e) => e.id === null || blockOf.get(e.id) !== block.id);
    if (max !== null && gains && block.exercises.length > max) {
      throw new PlanTreeError(422, 'too_many_exercises', `Block type '${block.fields.type}' allows a maximum of ${max} exercises.`);
    }
  }
}

/** Runs after the plan's own UPDATE, whose row lock serialises two saves of one plan. */
export async function savePlanTreeTx(tx: Tx, ctx: Context, workouts: WorkoutInput[]): Promise<PlanTreeChanges> {
  const { rows: plan } = await tx.query(
    'SELECT status FROM member_training_plans WHERE id = ? AND gym_id = ? FOR UPDATE', [ctx.planId, ctx.gymId]);
  if (isEndedPlan(plan[0]?.status)) throw new PlanTreeError(403, 'plan_read_only', 'Completed training plans are read-only');

  const { rows: workoutRows } = await tx.query(
    `SELECT w.*, ${workoutTranslationColumns('w', BASE_LOCALE)} FROM workouts w
      WHERE w.training_plan_id = ? AND w.gym_id = ? FOR UPDATE`, [ctx.planId, ctx.gymId]);
  const { rows: blockRows } = await tx.query(
    `SELECT b.* FROM workout_blocks b JOIN workouts w ON w.id = b.workout_id
      WHERE w.training_plan_id = ? AND w.gym_id = ? AND w.deleted_at IS NULL FOR UPDATE`, [ctx.planId, ctx.gymId]);
  const { rows: exerciseRows } = await tx.query(
    `SELECT e.* FROM workout_exercises e
       JOIN workout_blocks b ON b.id = e.workout_block_id AND b.deleted_at IS NULL
       JOIN workouts w ON w.id = b.workout_id AND w.deleted_at IS NULL
      WHERE w.training_plan_id = ? AND w.gym_id = ? FOR UPDATE`, [ctx.planId, ctx.gymId]);

  assertStillThere(workoutRows, workouts);
  assertStillThere(blockRows, workouts.flatMap((w) => w.blocks));
  assertStillThere(exerciseRows, workouts.flatMap((w) => w.blocks.flatMap((b) => b.exercises)));
  const templateIds = [...new Set(workouts.map((w) => w.workoutTemplateId).filter((id): id is number => id !== null))];
  await assertTemplatesAssignable(tx, ctx.gymId, templateIds);
  const base = await resolveExercises(tx, ctx.gymId, workouts, exerciseRows, templateIds);
  await assertResultTypes(tx, workouts);
  assertBlockLimits(workouts, exerciseRows);

  const planId = Number(ctx.planId);
  const savedWorkouts = await saveLevel(tx, ctx, LEVELS.workouts, workoutRows,
    workouts.map((w) => ({ id: w.id, parentId: planId, fields: w.fields })));
  const touched = savedWorkouts.changed;

  const storedWorkouts = new Map(workoutRows.map((r: any) => [r.id, withWorkoutTranslations(r)]));
  for (const [i, w] of workouts.entries()) {
    const was: any = storedWorkouts.get(savedWorkouts.ids[i]);
    if (was && sameMap(was.translations, w.translations.translations ?? was.translations)
      && sameMap(was.description_translations, w.translations.descriptionTranslations ?? was.description_translations)) continue;
    await writeWorkoutTranslations(tx, savedWorkouts.ids[i], w.translations);
    touched.add(savedWorkouts.ids[i]);
  }

  const blocks = workouts.flatMap((w, i) => w.blocks.map((block) => ({ block, workoutId: savedWorkouts.ids[i] })));
  const savedBlocks = await saveLevel(tx, ctx, LEVELS.blocks, blockRows,
    blocks.map(({ block, workoutId }) => ({ id: block.id, parentId: workoutId, fields: block.fields })));
  for (const id of savedBlocks.parents) touched.add(id);

  const savedExercises = await saveLevel(tx, ctx, LEVELS.exercises, exerciseRows,
    blocks.flatMap(({ block }, i) => block.exercises.map((e) => ({
      id: e.id, parentId: savedBlocks.ids[i],
      fields: {
        ...e.fields,
        exercise_id: base.has(e.exerciseId) ? null : e.exerciseId,
        base_exercise_id: base.has(e.exerciseId) ? e.exerciseId : null,
      },
    }))));
  const workoutOfBlock = new Map<number, number>(blockRows.map((r: any) => [r.id, r.workout_id]));
  blocks.forEach(({ workoutId }, i) => workoutOfBlock.set(savedBlocks.ids[i], workoutId));
  for (const id of savedExercises.parents) touched.add(workoutOfBlock.get(id)!);

  const created = savedWorkouts.ids.filter((_, i) => workouts[i].id === null);
  return {
    created,
    updated: savedWorkouts.ids.filter((id) => touched.has(id) && !created.includes(id)),
    deleted: savedWorkouts.removed,
  };
}

/**
 * `JSON_ARRAYAGG` over a pre-sorted derived table has no guaranteed order, and the editor saves
 * the order it was given, so every level of the tree is put in `position` order here.
 */
export function inPlanOrder<T extends { workouts?: unknown }>(plan: T): T {
  const sorted = (items: any) => (Array.isArray(items) ? [...items].sort((a, b) => a.position - b.position) : items);
  return {
    ...plan,
    workouts: sorted(plan.workouts)?.map?.((w: any) => ({
      ...w, blocks: sorted(w.blocks)?.map?.((b: any) => ({ ...b, exercises: sorted(b.exercises) })) ?? null,
    })) ?? null,
  };
}
