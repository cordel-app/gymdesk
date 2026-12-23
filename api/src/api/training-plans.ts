import { parseWorkoutDayInput, workoutDayOrAllDays } from '../domain/workoutDay';
import { exerciseFactSql } from '../domain/exerciseFactSql';
import { Router } from 'express';
import { gymToday } from '../domain/workoutProgress';
import { baseTrainingPlanName, isSameDayEdit } from '../domain/trainingPlanVersioning';
import { type ImageSex, effectiveImageUrlSql, effectiveImageThumbnailUrlSql, exerciseGenderImagePairsSql, exerciseGenderImageColumnsSql, effectiveVideoPosterSql, effectiveVideoUrlSql } from '../domain/effectiveExerciseImage';
import { localizedDescriptionExpr, localizedShortDescriptionExpr } from '../domain/exerciseDescriptionTranslations';
import { db, Tx } from '../infra/db';
import { parseBlockResultUnit } from '../domain/blockResultUnits';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { insertAndFetch } from '../infra/db-helpers';
import { trainingPlanErrorBody } from './training-plan-creation';
import { activateDraftTrainingPlanTx, assertStartsToday, gymLocalToday, isEndedPlan, loadActivationPreview } from './training-plan-activation';
import { sameAssignedPlanContent } from '../domain/assignedPlanContent';
import { loadTrainingPlanContent, loadTrainingPlanTexts } from './assigned-plan-content';
import { localizedExerciseNameSql } from '../domain/exerciseTranslations';
import { BASE_LOCALE, SUPPORTED_LOCALES, SupportedLocale, TRANSLATABLE_LOCALES, getRequestLocale } from '../infra/locale';
import {
  copyWorkoutTranslations,
  parseWorkoutTranslations,
  withWorkoutTranslations,
  workoutDescriptionTranslationsSql,
  workoutDisplayDescriptionSql,
  workoutDisplayNameSql,
  workoutNameTranslationsSql,
  workoutTranslationColumns,
  writeWorkoutTranslations,
} from '../domain/workoutTranslations';
import {
  copyTrainingPlanTranslations,
  parseTrainingPlanTranslations,
  trainingPlanTextColumns,
  writeTrainingPlanTranslations,
} from '../domain/trainingPlanTranslations';
import { memberNotesSetParams, parseMemberNotesInput } from '../domain/nutritionPlanMemberNotes';

/**
 * #55: the clone/assigned-plan hierarchy — TrainingPlan -> Workout ->
 * WorkoutBlock -> WorkoutExercise. Mounted at /members/:memberId/training-plans
 * (mergeParams: true). A TrainingPlan is created either by cloning a
 * TrainingPlanTemplate or from scratch (see member-training-plans.ts's
 * assign transaction); once assigned a trainer can freely restructure it via
 * the full nested CRUD below — editing here never touches the original
 * template. Mirrors workout-templates.ts's structure exactly.
 */

export const trainingPlansRouter = Router({ mergeParams: true });

const BLOCK_TYPES = ['Standard', 'Superset', 'Triset', 'GiantSet', 'Circuit', 'EMOM', 'AMRAP', 'Tabata'];
// null = unlimited
const BLOCK_TYPE_MAX_EXERCISES: Record<string, number | null> = {
  Standard: 1, Superset: 2, Triset: 3,
  GiantSet: null, Circuit: null, EMOM: null, AMRAP: null, Tabata: null,
};
// #67 lifecycle: draft/active/expired/completed/cancelled/deleted ('inactive' remapped to 'expired' in migration 054).
// #112 completes a plan through POST /complete; #3477 activates a Draft through POST /activate, and
// PUT never changes the status.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function reorder(tx: Tx, table: string, parentColumn: string, parentId: string, orderedIds: number[]) {
  await tx.query(`UPDATE ${table} SET position = position + 1000000 WHERE ${parentColumn} = ?`, [parentId]);
  for (let i = 0; i < orderedIds.length; i++) {
    await tx.query(`UPDATE ${table} SET position = ? WHERE id = ? AND ${parentColumn} = ?`, [i + 1, orderedIds[i], parentId]);
  }
}

async function planExists(planId: string, memberId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
    [planId, memberId, gymId],
  );
  return rows.length > 0;
}

async function assertPlanWritable(planId: string, memberId: string, gymId: string): Promise<void> {
  const { rows } = await db.query(
    "SELECT status FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
    [planId, memberId, gymId],
  );
  if (rows.length === 0) throw Object.assign(new Error('Training plan not found'), { status: 404 });
  if (isEndedPlan(rows[0].status)) throw Object.assign(new Error('Completed training plans are read-only'), { status: 403 });
}

async function workoutExists(workoutId: string, planId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM workouts WHERE id = ? AND training_plan_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [workoutId, planId, gymId],
  );
  return rows.length > 0;
}

async function blockExists(blockId: string, workoutId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM workout_blocks WHERE id = ? AND workout_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [blockId, workoutId, gymId],
  );
  return rows.length > 0;
}

function parseBlockBody(body: Record<string, unknown>):
  | { name: string | null; description: string | null; type: string;
      rounds: number | null; duration_seconds: number | null; work_seconds: number | null; rest_seconds: number | null;
      is_optional: boolean; notes: string | null; result_unit: string | null }
  | string
{
  const name = body.name as string | null | undefined;
  const description = body.description as string | null | undefined;
  const type = body.type as string | undefined;
  const notes = body.notes as string | null | undefined;
  if (!type || !BLOCK_TYPES.includes(type)) return `type must be one of: ${BLOCK_TYPES.join(', ')}`;
  const unitResult = parseBlockResultUnit(type, body.result_unit);
  if (typeof unitResult === 'string') return unitResult;
  const toIntOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
  return {
    name: name?.trim() || null,
    description: description ?? null,
    type,
    rounds: toIntOrNull(body.rounds),
    duration_seconds: toIntOrNull(body.duration_seconds),
    work_seconds: toIntOrNull(body.work_seconds),
    rest_seconds: toIntOrNull(body.rest_seconds),
    is_optional: Boolean(body.is_optional),
    notes: notes ?? null,
    result_unit: unitResult.unit,
  };
}

function parseExerciseItemBody(body: Record<string, unknown>):
  | { exercise_id: number; min_reps: number | null; max_reps: number | null; sets: number | null;
      rest_seconds: number | null; tempo: string | null; notes: string | null;
      result_type_id: number | null; target_value: number | null; min_value: number | null;
      max_value: number | null; unit: string | null }
  | string
{
  const exerciseId = Number(body.exercise_id);
  if (!Number.isInteger(exerciseId) || exerciseId <= 0) return 'exercise_id is required';
  const toIntOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
  const toFloatOrNull = (v: unknown) => (v == null || v === '' ? null : parseFloat(String(v)));
  const tempo = body.tempo as string | null | undefined;
  const notes = body.notes as string | null | undefined;
  const unit = body.unit as string | null | undefined;
  return {
    exercise_id: exerciseId,
    min_reps: toIntOrNull(body.min_reps),
    max_reps: toIntOrNull(body.max_reps),
    sets: toIntOrNull(body.sets),
    rest_seconds: toIntOrNull(body.rest_seconds),
    tempo: tempo?.trim() || null,
    notes: notes ?? null,
    result_type_id: toIntOrNull(body.result_type_id),
    target_value: toFloatOrNull(body.target_value),
    min_value: toFloatOrNull(body.min_value),
    max_value: toFloatOrNull(body.max_value),
    unit: unit?.trim() || null,
  };
}

// MySQL's JSON_ARRAYAGG has no ORDER BY clause of its own — each level aggregates
// over a derived table that is pre-sorted by position, not the aggregate itself.
export const planTreeSelect = (locale: SupportedLocale, sex: ImageSex = 'male') => `
  SELECT tp.*, ${trainingPlanTextColumns('tp', locale)},
    (SELECT JSON_ARRAYAGG(item) FROM (
      SELECT JSON_OBJECT(
          'id', w.id, 'position', w.position, 'name', w.name, 'description', w.description,
          'display_name', ${workoutDisplayNameSql('w', locale)}, 'translations', ${workoutNameTranslationsSql('w')},
          'display_description', ${workoutDisplayDescriptionSql('w', locale)},
          'description_translations', ${workoutDescriptionTranslationsSql('w')},
          'scheduled_weekday', w.scheduled_weekday, 'numbered_day', w.numbered_day,
          'blocks', (SELECT JSON_ARRAYAGG(item) FROM (
            SELECT JSON_OBJECT(
                'id', b.id, 'position', b.position, 'name', b.name, 'description', b.description,
                'type', b.type, 'rounds', b.rounds,
                'duration_seconds', b.duration_seconds, 'work_seconds', b.work_seconds, 'rest_seconds', b.rest_seconds,
                'is_optional', b.is_optional, 'notes', b.notes, 'result_unit', b.result_unit,
                'exercises', (SELECT JSON_ARRAYAGG(item) FROM (
                  SELECT JSON_OBJECT(
                      'id', we.id, 'position', we.position, 'exercise_id', COALESCE(we.base_exercise_id, we.exercise_id), 'exercise_name', ${localizedExerciseNameSql('e', locale)},
                      'exercise_image_url', ${effectiveImageUrlSql('e', sex)}, 'exercise_image_thumbnail_url', ${effectiveImageThumbnailUrlSql('e', sex)}, ${exerciseGenderImagePairsSql('e')}, 'exercise_video_url', ${effectiveVideoUrlSql('e', sex)}, 'exercise_video_thumbnail_url', ${effectiveVideoPosterSql('e', sex)},
                      'exercise_description', ${localizedDescriptionExpr('e', locale)},
                      'exercise_short_description', ${localizedShortDescriptionExpr('e', locale)},
                      'exercise_category', ${exerciseFactSql('e', 'category')}, 'exercise_equipment', ${exerciseFactSql('e', 'equipment')},
                      'exercise_muscles', (SELECT JSON_ARRAYAGG(mm.slug) FROM (SELECT DISTINCT em.exercise_id, m.slug FROM exercise_muscles em JOIN muscles m ON m.id = em.muscle_id) mm WHERE mm.exercise_id = e.id),
                      'exercise_primary_muscles', (SELECT JSON_ARRAYAGG(mm.slug) FROM (SELECT DISTINCT em.exercise_id, m.slug FROM exercise_muscles em JOIN muscles m ON m.id = em.muscle_id WHERE em.role = 'principal') mm WHERE mm.exercise_id = e.id),
                      'min_reps', we.min_reps, 'max_reps', we.max_reps, 'sets', we.sets,
                      'rest_seconds', we.rest_seconds, 'tempo', we.tempo, 'notes', we.notes,
                      'result_type_id', we.result_type_id, 'result_type_slug', rt.slug, 'result_type_name', rt.name,
                      'target_value', we.target_value, 'min_value', we.min_value, 'max_value', we.max_value,
                      'unit', we.unit) AS item
                  FROM workout_exercises we
                  JOIN exercise_catalogue e ON e.id = COALESCE(we.base_exercise_id, we.exercise_id)
                  LEFT JOIN result_types rt ON rt.id = we.result_type_id
                  WHERE we.workout_block_id = b.id AND we.deleted_at IS NULL
                  ORDER BY we.position
                ) t3)
              ) AS item
            FROM workout_blocks b WHERE b.workout_id = w.id AND b.deleted_at IS NULL
            ORDER BY b.position
          ) t2)
        ) AS item
      FROM workouts w WHERE w.training_plan_id = tp.id AND w.deleted_at IS NULL
      ORDER BY w.position
    ) t1) AS workouts
  FROM member_training_plans tp
`;

/** One Workout as the write routes answer it: the row plus its translations (#3604 stage 4). */
async function loadWorkoutRow(workoutId: number | string, locale: SupportedLocale): Promise<any> {
  const { rows } = await db.query(
    `SELECT w.*, ${workoutTranslationColumns('w', locale)} FROM workouts w WHERE w.id = ?`,
    [workoutId],
  );
  return withWorkoutTranslations(rows[0]);
}

/** Copies a plan tree's workouts, blocks and exercises into `newPlanId`: fully independent rows. */
async function copyPlanContentsTx(tx: Tx, gymId: string, gymMembershipId: number | null, newId: number, src: any): Promise<void> {
  for (const w of src.workouts ?? []) {
    const { insertId: wId } = await tx.query(
      'INSERT INTO workouts (gym_id, training_plan_id, name, description, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [gymId, newId, w.name, w.description, w.position, w.scheduled_weekday, w.numbered_day ?? null],
    );
    // #3604 stage 4: the copy carries the Workout's translations.
    if (w.id != null) await copyWorkoutTranslations(tx, w.id, wId);
    for (const b of w.blocks ?? []) {
      const { insertId: bId } = await tx.query(
        `INSERT INTO workout_blocks
          (gym_id, workout_id, position, name, description, type,
           rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, wId, b.position, b.name, b.description, b.type,
         b.rounds, b.duration_seconds, b.work_seconds, b.rest_seconds, b.is_optional, b.notes, b.result_unit ?? null, gymMembershipId],
      );
      for (const ex of b.exercises ?? []) {
        await tx.query(
          `INSERT INTO workout_exercises
            (gym_id, workout_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
             result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
           VALUES (?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, bId, ex.exercise_id, ex.exercise_id, ex.position, ex.min_reps, ex.max_reps, ex.sets,
           ex.rest_seconds, ex.tempo, ex.notes,
           ex.result_type_id ?? null, ex.target_value ?? null, ex.min_value ?? null, ex.max_value ?? null, ex.unit ?? null,
           gymMembershipId],
        );
      }
    }
  }
}

/* ---- TrainingPlan ---- */

/**
 * #3604 stage 5: the languages an assigned Workout's name and description are
 * entered in, for the Admin's globe editor. `GET /workout-templates/locales`'
 * contract, on this router so it needs no Workout Templates flag; registered
 * before `/:planId`.
 */
trainingPlansRouter.get('/locales', (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

trainingPlansRouter.get('/:planId', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const { rows } = await db.query(
      `${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ? AND tp.member_id = ? AND tp.gym_id = ? AND tp.status != 'deleted'`,
      [planId, memberId, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  const { name, description, status, start_date, end_date } = req.body;
  if (start_date != null && !(typeof start_date === 'string' && DATE_RE.test(start_date))) {
    return res.status(400).json({ error: 'start_date must be YYYY-MM-DD' });
  }
  if (end_date != null && !(typeof end_date === 'string' && DATE_RE.test(end_date))) {
    return res.status(400).json({ error: 'end_date must be YYYY-MM-DD' });
  }
  // #4011 stage 3: the three texts in every language, and the Member Notes.
  const texts = parseTrainingPlanTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  try {
    const { rows: planRows } = await db.query(
      "SELECT status, end_date, draft_of_plan_id FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
      [planId, memberId, gymId],
    );
    if (planRows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    if (isEndedPlan(planRows[0].status)) return res.status(403).json({ error: 'Completed training plans are read-only' });

    // #3477: the status is not edited here. Saving a Draft keeps it a Draft (reversing #1958's
    // activate-on-save); it becomes Active only through POST /activate (or /publish-version), and
    // an Active plan ends through POST /complete. A body repeating the stored status is accepted.
    if (status != null && status !== planRows[0].status) {
      return res.status(400).json({
        error: 'The status of a training plan is changed through its actions (Activate, Complete), not by editing it',
        code: 'status_not_editable',
      });
    }
    const rowCount = await db.transaction(async (tx) => {
      const { rowCount: n } = await tx.query(
        `UPDATE member_training_plans SET
          name = COALESCE(?, name), description = IF(?, ?, description),
          member_notes = IF(?, ?, member_notes),
          start_date = COALESCE(?, start_date), end_date = IF(?, ?, end_date),
          modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'`,
        [name?.trim() ?? null, 'description' in req.body ? 1 : 0, description ?? null,
         ...memberNotesSetParams(memberNotes),
         start_date ?? null, 'end_date' in req.body ? 1 : 0, end_date ?? null, actor,
         planId, memberId, gymId],
      );
      if ((n ?? 0) > 0) await writeTrainingPlanTranslations(tx, planId, texts);
      return n ?? 0;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Training plan not found' });
    const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [planId]);
    recordAudit(req, { action: 'update', entityType: 'training_plan', entityId: planId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.delete('/:planId', requireModuleWrite('TRAINING'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  const { rowCount } = await db.query(
    "UPDATE member_training_plans SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
    [resolveRequestActor(ctx), planId, memberId, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Training plan not found' });
  recordAudit(req, { action: 'delete', entityType: 'training_plan', entityId: planId });
  res.status(204).send();
});

/* ---- Workout (clone-side) ---- */

trainingPlansRouter.post('/:planId/workouts', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try { await assertPlanWritable(planId, memberId, gymId); } catch (e: any) { return res.status(e.status ?? 500).json({ error: e.message }); }
  const { name, description } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
  const dayInput = parseWorkoutDayInput(req.body);
  if (dayInput.kind === 'error') return res.status(400).json({ error: dayInput.error });
  const day = workoutDayOrAllDays(dayInput);
  const parsedTranslations = parseWorkoutTranslations(req.body);
  if (parsedTranslations.error) return res.status(400).json({ error: parsedTranslations.error });
  try {
    const workoutId = await db.transaction(async (tx) => {
      const { rows: posRows } = await tx.query(
        'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workouts WHERE training_plan_id = ?',
        [planId],
      );
      const { insertId } = await tx.query(
        'INSERT INTO workouts (gym_id, training_plan_id, name, description, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [gymId, planId, name.trim(), description ?? null, posRows[0].next_position, day.scheduled_weekday, day.numbered_day],
      );
      await writeWorkoutTranslations(tx, insertId, parsedTranslations);
      return insertId;
    });
    const row = await loadWorkoutRow(workoutId, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'workout', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/reorder', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try { await assertPlanWritable(planId, memberId, gymId); } catch (e: any) { return res.status(e.status ?? 500).json({ error: e.message }); }
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of workout ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'workouts', 'training_plan_id', planId, order));
    const { rows } = await db.query(
      'SELECT * FROM workouts WHERE training_plan_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [planId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/:workoutId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId, workoutId } = req.params as { memberId: string; planId: string; workoutId: string };
  try { await assertPlanWritable(planId, memberId, gymId); } catch (e: any) { return res.status(e.status ?? 500).json({ error: e.message }); }
  const { name, description } = req.body;
  const dayInput = parseWorkoutDayInput(req.body);
  if (dayInput.kind === 'error') return res.status(400).json({ error: dayInput.error });
  const day = workoutDayOrAllDays(dayInput);
  if (description != null && typeof description !== 'string') return res.status(400).json({ error: 'description must be a string' });
  // A blank note is a cleared note.
  const normalizedDescription = typeof description === 'string' && description.trim() !== '' ? description : null;
  const parsedTranslations = parseWorkoutTranslations(req.body);
  if (parsedTranslations.error) return res.status(400).json({ error: parsedTranslations.error });
  try {
    const rowCount = await db.transaction(async (tx) => {
      const { rowCount: updated } = await tx.query(
      // #3466: every field is partial — a rename or a notes edit must not clear
      // the day, so it is written only when the body names one of its two fields.
      `UPDATE workouts SET name = COALESCE(?, name), description = IF(?, ?, description),
         scheduled_weekday = IF(?, ?, scheduled_weekday), numbered_day = IF(?, ?, numbered_day)
       WHERE id = ? AND training_plan_id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [name?.trim() ?? null, 'description' in req.body ? 1 : 0, normalizedDescription,
       dayInput.kind === 'value' ? 1 : 0, day.scheduled_weekday, dayInput.kind === 'value' ? 1 : 0, day.numbered_day, workoutId, planId, gymId],
      );
      if (updated > 0) await writeWorkoutTranslations(tx, workoutId, parsedTranslations);
      return updated;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Workout not found' });
    const row = await loadWorkoutRow(workoutId, getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'workout', entityId: workoutId, next: row });
    res.json(row);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.delete('/:planId/workouts/:workoutId', requireModuleWrite('TRAINING'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { planId, workoutId } = req.params as { planId: string; workoutId: string };
  const { rowCount } = await db.query(
    'UPDATE workouts SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND training_plan_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [workoutId, planId, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Workout not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout', entityId: workoutId });
  res.status(204).send();
});

/* ---- WorkoutBlock (clone-side) ---- */

trainingPlansRouter.post('/:planId/workouts/:workoutId/blocks', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { planId, workoutId } = req.params as { planId: string; workoutId: string };
  if (!(await workoutExists(workoutId, planId, gymId))) return res.status(404).json({ error: 'Workout not found' });
  const parsed = parseBlockBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_blocks WHERE workout_id = ?',
      [workoutId],
    );
    const row = await insertAndFetch(
      `INSERT INTO workout_blocks
        (gym_id, workout_id, position, name, description, type,
         rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, workoutId, posRows[0].next_position, parsed.name, parsed.description, parsed.type,
       parsed.rounds, parsed.duration_seconds, parsed.work_seconds, parsed.rest_seconds, parsed.is_optional, parsed.notes, parsed.result_unit ?? null,
       gymMembershipId],
      'SELECT * FROM workout_blocks WHERE id = ?',
      (id) => [id],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_block', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/reorder', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { planId, workoutId } = req.params as { planId: string; workoutId: string };
  if (!(await workoutExists(workoutId, planId, gymId))) return res.status(404).json({ error: 'Workout not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of block ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'workout_blocks', 'workout_id', workoutId, order));
    const { rows } = await db.query(
      'SELECT * FROM workout_blocks WHERE workout_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [workoutId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/:blockId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { planId, workoutId, blockId } = req.params as { planId: string; workoutId: string; blockId: string };
  if (!(await workoutExists(workoutId, planId, gymId))) return res.status(404).json({ error: 'Workout not found' });
  const parsed = parseBlockBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rowCount } = await db.query(
      `UPDATE workout_blocks SET
        name = ?, description = ?, type = ?, rounds = ?, duration_seconds = ?,
        work_seconds = ?, rest_seconds = ?, is_optional = ?, notes = ?, result_unit = ?,
        modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
       WHERE id = ? AND workout_id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [parsed.name, parsed.description, parsed.type, parsed.rounds, parsed.duration_seconds,
       parsed.work_seconds, parsed.rest_seconds, parsed.is_optional, parsed.notes, parsed.result_unit, gymMembershipId,
       blockId, workoutId, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Block not found' });
    const { rows } = await db.query('SELECT * FROM workout_blocks WHERE id = ?', [blockId]);
    recordAudit(req, { action: 'update', entityType: 'workout_block', entityId: blockId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.delete('/:planId/workouts/:workoutId/blocks/:blockId', requireModuleWrite('TRAINING'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { workoutId, blockId } = req.params as { workoutId: string; blockId: string };
  const { rowCount } = await db.query(
    'UPDATE workout_blocks SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND workout_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [blockId, workoutId, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Block not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout_block', entityId: blockId });
  res.status(204).send();
});

/* ---- WorkoutExercise (clone-side) ---- */

trainingPlansRouter.post('/:planId/workouts/:workoutId/blocks/:blockId/exercises', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { workoutId, blockId } = req.params as { workoutId: string; blockId: string };
  if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
  const parsed = parseExerciseItemBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: blockRows } = await db.query(
      `SELECT b.type, COUNT(we.id) AS ex_count
       FROM workout_blocks b
       LEFT JOIN workout_exercises we ON we.workout_block_id = b.id AND we.deleted_at IS NULL
       WHERE b.id = ?
       GROUP BY b.id`,
      [blockId],
    );
    const maxEx = BLOCK_TYPE_MAX_EXERCISES[blockRows[0].type];
    if (maxEx !== null && blockRows[0].ex_count >= maxEx) {
      return res.status(422).json({
        error: 'MaximumExercisesExceeded',
        message: `Block type '${blockRows[0].type}' allows a maximum of ${maxEx} exercises.`,
      });
    }
    const { rows: exRows } = await db.query('SELECT 1 FROM exercises WHERE id = ? AND gym_id = ?', [parsed.exercise_id, gymId]);
    if (exRows.length === 0) return res.status(400).json({ error: 'exercise_id does not belong to this gym' });
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_exercises WHERE workout_block_id = ?',
      [blockId],
    );
    const row = await insertAndFetch(
      `INSERT INTO workout_exercises
        (gym_id, workout_block_id, exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
         result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, blockId, parsed.exercise_id, posRows[0].next_position, parsed.min_reps, parsed.max_reps,
       parsed.sets, parsed.rest_seconds, parsed.tempo, parsed.notes,
       parsed.result_type_id, parsed.target_value, parsed.min_value, parsed.max_value, parsed.unit, gymMembershipId],
      `SELECT we.*, COALESCE(we.base_exercise_id, we.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_exercises we JOIN exercise_catalogue e ON e.id = COALESCE(we.base_exercise_id, we.exercise_id) WHERE we.id = ?`,
      (id) => [id],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_exercise', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/:blockId/exercises/reorder', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { workoutId, blockId } = req.params as { workoutId: string; blockId: string };
  if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of exercise-item ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'workout_exercises', 'workout_block_id', blockId, order));
    const { rows } = await db.query(
      'SELECT *, COALESCE(base_exercise_id, exercise_id) AS exercise_id FROM workout_exercises WHERE workout_block_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [blockId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/:blockId/exercises/:exId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { workoutId, blockId, exId } = req.params as { workoutId: string; blockId: string; exId: string };
  if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
  const parsed = parseExerciseItemBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: exRows } = await db.query('SELECT 1 FROM exercises WHERE id = ? AND gym_id = ?', [parsed.exercise_id, gymId]);
    if (exRows.length === 0) return res.status(400).json({ error: 'exercise_id does not belong to this gym' });
    const { rowCount } = await db.query(
      `UPDATE workout_exercises SET
        exercise_id = ?, min_reps = ?, max_reps = ?, sets = ?, rest_seconds = ?, tempo = ?, notes = ?,
        result_type_id = ?, target_value = ?, min_value = ?, max_value = ?, unit = ?,
        modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
       WHERE id = ? AND workout_block_id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [parsed.exercise_id, parsed.min_reps, parsed.max_reps, parsed.sets, parsed.rest_seconds, parsed.tempo, parsed.notes,
       parsed.result_type_id, parsed.target_value, parsed.min_value, parsed.max_value, parsed.unit,
       gymMembershipId, exId, blockId, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Exercise item not found' });
    const { rows } = await db.query(
      `SELECT we.*, COALESCE(we.base_exercise_id, we.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_exercises we JOIN exercise_catalogue e ON e.id = COALESCE(we.base_exercise_id, we.exercise_id) WHERE we.id = ?`,
      [exId],
    );
    recordAudit(req, { action: 'update', entityType: 'workout_exercise', entityId: exId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

trainingPlansRouter.delete('/:planId/workouts/:workoutId/blocks/:blockId/exercises/:exId', requireModuleWrite('TRAINING'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { blockId, exId } = req.params as { blockId: string; exId: string };
  const { rowCount } = await db.query(
    'UPDATE workout_exercises SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND workout_block_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [exId, blockId, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Exercise item not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout_exercise', entityId: exId });
  res.status(204).send();
});

/* ---- #67: cross-parent moves + duplicates (clone-side has no structural limits) ---- */

const COPY_NAME_LIMIT = 200;
const copyName = (name: string | null) => (name ? `${name} (copy)`.slice(0, COPY_NAME_LIMIT) : null);

// A block anywhere inside this plan (any workout) — validates move targets.
async function blockInPlan(blockId: string | number, planId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM workout_blocks b JOIN workouts w ON w.id = b.workout_id
     WHERE b.id = ? AND w.training_plan_id = ? AND b.gym_id = ?
       AND b.deleted_at IS NULL AND w.deleted_at IS NULL`,
    [blockId, planId, gymId],
  );
  return rows.length > 0;
}

/**
 * Move a block to another workout of the same plan. Mirrors the #63
 * cross-template block move: park the block on a temporary high position
 * (the (workout_id, position) unique index would collide otherwise), then
 * recompact both workouts in one transaction. position is 1-based within the
 * target; omitted → append at the end.
 */
trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/:blockId/move', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { memberId, planId, workoutId, blockId } = req.params as { memberId: string; planId: string; workoutId: string; blockId: string };
  const targetId = Number(req.body.target_workout_id);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: 'target_workout_id is required' });
  if (String(targetId) === workoutId) return res.status(400).json({ error: 'target must differ from the current workout; use reorder instead' });
  const position = req.body.position == null ? null : Number(req.body.position);
  if (position !== null && (!Number.isInteger(position) || position < 1)) {
    return res.status(400).json({ error: 'position must be a positive integer' });
  }
  try {
    if (!(await planExists(planId, memberId, gymId))) return res.status(404).json({ error: 'Training plan not found' });
    if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
    if (!(await workoutExists(String(targetId), planId, gymId))) {
      return res.status(400).json({ error: 'target_workout_id must be a workout of this plan' });
    }
    await db.transaction(async (tx) => {
      const { rows: sourceRows } = await tx.query(
        'SELECT id FROM workout_blocks WHERE workout_id = ? AND deleted_at IS NULL AND id != ? ORDER BY position',
        [workoutId, blockId],
      );
      const { rows: targetRows } = await tx.query(
        'SELECT id FROM workout_blocks WHERE workout_id = ? AND deleted_at IS NULL ORDER BY position',
        [targetId],
      );
      const targetOrder = targetRows.map((r: { id: number }) => r.id);
      const insertAt = position === null ? targetOrder.length : Math.min(position - 1, targetOrder.length);
      targetOrder.splice(insertAt, 0, Number(blockId));
      await tx.query(
        `UPDATE workout_blocks SET workout_id = ?, position = position + 2000000,
                modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
         WHERE id = ?`,
        [targetId, gymMembershipId, blockId],
      );
      if (sourceRows.length > 0) {
        await reorder(tx, 'workout_blocks', 'workout_id', workoutId, sourceRows.map((r: { id: number }) => r.id));
      }
      await reorder(tx, 'workout_blocks', 'workout_id', String(targetId), targetOrder);
    });
    const { rows } = await db.query('SELECT * FROM workout_blocks WHERE id = ?', [blockId]);
    recordAudit(req, { action: 'update', entityType: 'workout_block', entityId: blockId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// Move an exercise item to another block of the same plan. Same park-then-recompact shape.
trainingPlansRouter.put('/:planId/workouts/:workoutId/blocks/:blockId/exercises/:exId/move', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { memberId, planId, workoutId, blockId, exId } = req.params as
    { memberId: string; planId: string; workoutId: string; blockId: string; exId: string };
  const targetId = Number(req.body.target_block_id);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: 'target_block_id is required' });
  if (String(targetId) === blockId) return res.status(400).json({ error: 'target must differ from the current block; use reorder instead' });
  const position = req.body.position == null ? null : Number(req.body.position);
  if (position !== null && (!Number.isInteger(position) || position < 1)) {
    return res.status(400).json({ error: 'position must be a positive integer' });
  }
  try {
    if (!(await planExists(planId, memberId, gymId))) return res.status(404).json({ error: 'Training plan not found' });
    if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
    const { rows: exRows } = await db.query(
      'SELECT 1 FROM workout_exercises WHERE id = ? AND workout_block_id = ? AND gym_id = ? AND deleted_at IS NULL',
      [exId, blockId, gymId],
    );
    if (exRows.length === 0) return res.status(404).json({ error: 'Exercise item not found' });
    if (!(await blockInPlan(targetId, planId, gymId))) {
      return res.status(400).json({ error: 'target_block_id must be a block of this plan' });
    }
    await db.transaction(async (tx) => {
      const { rows: sourceRows } = await tx.query(
        'SELECT id FROM workout_exercises WHERE workout_block_id = ? AND deleted_at IS NULL AND id != ? ORDER BY position',
        [blockId, exId],
      );
      const { rows: targetRows } = await tx.query(
        'SELECT id FROM workout_exercises WHERE workout_block_id = ? AND deleted_at IS NULL ORDER BY position',
        [targetId],
      );
      const targetOrder = targetRows.map((r: { id: number }) => r.id);
      const insertAt = position === null ? targetOrder.length : Math.min(position - 1, targetOrder.length);
      targetOrder.splice(insertAt, 0, Number(exId));
      await tx.query(
        `UPDATE workout_exercises SET workout_block_id = ?, position = position + 2000000,
                modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
         WHERE id = ?`,
        [targetId, gymMembershipId, exId],
      );
      if (sourceRows.length > 0) {
        await reorder(tx, 'workout_exercises', 'workout_block_id', blockId, sourceRows.map((r: { id: number }) => r.id));
      }
      await reorder(tx, 'workout_exercises', 'workout_block_id', String(targetId), targetOrder);
    });
    const { rows } = await db.query(
      `SELECT we.*, COALESCE(we.base_exercise_id, we.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_exercises we JOIN exercise_catalogue e ON e.id = COALESCE(we.base_exercise_id, we.exercise_id) WHERE we.id = ?`,
      [exId],
    );
    recordAudit(req, { action: 'update', entityType: 'workout_exercise', entityId: exId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// Duplicate a workout (with its blocks and exercises) at the end of the plan.
trainingPlansRouter.post('/:planId/workouts/:workoutId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { memberId, planId, workoutId } = req.params as { memberId: string; planId: string; workoutId: string };
  try {
    if (!(await planExists(planId, memberId, gymId))) return res.status(404).json({ error: 'Training plan not found' });
    const { rows: sourceRows } = await db.query(
      'SELECT * FROM workouts WHERE id = ? AND training_plan_id = ? AND gym_id = ? AND deleted_at IS NULL',
      [workoutId, planId, gymId],
    );
    if (sourceRows.length === 0) return res.status(404).json({ error: 'Workout not found' });
    const source = sourceRows[0];

    const newWorkoutId = await db.transaction(async (tx) => {
      const { rows: posRows } = await tx.query(
        'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workouts WHERE training_plan_id = ?',
        [planId],
      );
      const { insertId: copyId } = await tx.query(
        'INSERT INTO workouts (gym_id, training_plan_id, name, description, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [gymId, planId, copyName(source.name), source.description, posRows[0].next_position, source.scheduled_weekday, source.numbered_day],
      );
      await copyWorkoutTranslations(tx, workoutId, copyId);
      const { rows: blockRows } = await tx.query(
        'SELECT * FROM workout_blocks WHERE workout_id = ? AND deleted_at IS NULL ORDER BY position ASC',
        [workoutId],
      );
      for (const block of blockRows) {
        const { insertId: newBlockId } = await tx.query(
          `INSERT INTO workout_blocks
            (gym_id, workout_id, position, name, description, type,
             rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, copyId, block.position, block.name, block.description, block.type,
           block.rounds, block.duration_seconds, block.work_seconds, block.rest_seconds, block.is_optional, block.notes, block.result_unit ?? null,
           gymMembershipId],
        );
        await tx.query(
          `INSERT INTO workout_exercises
            (gym_id, workout_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
             result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
           SELECT gym_id, ?, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
             result_type_id, target_value, min_value, max_value, unit, ?
           FROM workout_exercises WHERE workout_block_id = ? AND deleted_at IS NULL`,
          [newBlockId, gymMembershipId, block.id],
        );
      }
      return copyId;
    });

    const row = await loadWorkoutRow(newWorkoutId, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'workout', entityId: newWorkoutId, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

// Duplicate a block (with its exercises) at the end of the same workout.
trainingPlansRouter.post('/:planId/workouts/:workoutId/blocks/:blockId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { planId, workoutId, blockId } = req.params as { planId: string; workoutId: string; blockId: string };
  try {
    if (!(await workoutExists(workoutId, planId, gymId))) return res.status(404).json({ error: 'Workout not found' });
    const { rows: sourceRows } = await db.query(
      'SELECT * FROM workout_blocks WHERE id = ? AND workout_id = ? AND gym_id = ? AND deleted_at IS NULL',
      [blockId, workoutId, gymId],
    );
    if (sourceRows.length === 0) return res.status(404).json({ error: 'Block not found' });
    const source = sourceRows[0];

    const newBlockId = await db.transaction(async (tx) => {
      const { rows: posRows } = await tx.query(
        'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_blocks WHERE workout_id = ?',
        [workoutId],
      );
      const { insertId: copyId } = await tx.query(
        `INSERT INTO workout_blocks
          (gym_id, workout_id, position, name, description, type,
           rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, workoutId, posRows[0].next_position, copyName(source.name), source.description, source.type,
         source.rounds, source.duration_seconds, source.work_seconds, source.rest_seconds, source.is_optional, source.notes, source.result_unit ?? null,
         gymMembershipId],
      );
      await tx.query(
        `INSERT INTO workout_exercises
          (gym_id, workout_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
           result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
         SELECT gym_id, ?, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes,
           result_type_id, target_value, min_value, max_value, unit, ?
         FROM workout_exercises WHERE workout_block_id = ? AND deleted_at IS NULL`,
        [copyId, gymMembershipId, blockId],
      );
      return copyId;
    });

    const { rows } = await db.query('SELECT * FROM workout_blocks WHERE id = ?', [newBlockId]);
    recordAudit(req, { action: 'create', entityType: 'workout_block', entityId: newBlockId, next: rows[0] });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// #112: Complete a plan — sets status=completed and stamps end_date.
trainingPlansRouter.post('/:planId/complete', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  const endDate = req.body.end_date ?? null;
  if (endDate != null && !(typeof endDate === 'string' && DATE_RE.test(endDate))) {
    return res.status(400).json({ error: 'end_date must be YYYY-MM-DD' });
  }
  try {
    const { rows: planRows } = await db.query(
      "SELECT status FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
      [planId, memberId, gymId],
    );
    if (planRows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    if (isEndedPlan(planRows[0].status)) return res.status(400).json({ error: `Training plan is already ${planRows[0].status}` });
    // #4734: a Draft was never the member's plan, so it cannot end as one (it would enter their history).
    if (planRows[0].status === 'draft') return res.status(409).json({ error: 'A Draft training plan cannot be completed; activate it first', code: 'not_active' });
    // #1967: the completion day is the gym's local day, not the UTC one.
    const { rows: gymRows } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
    const resolvedEndDate = endDate ?? gymToday(new Date(), gymRows[0]?.time_zone ?? 'Europe/Madrid');
    await db.query(
      `UPDATE member_training_plans SET status = 'completed', end_date = ?,
              modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND member_id = ? AND gym_id = ?`,
      [resolvedEndDate, actor, planId, memberId, gymId],
    );
    const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [planId]);
    recordAudit(req, { action: 'status_change', entityType: 'training_plan', entityId: planId,
      previous: { status: planRows[0].status }, next: { status: 'completed', end_date: resolvedEndDate } });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// #112: Duplicate a training plan (all workouts, blocks, exercises) into a new draft plan.
trainingPlansRouter.post('/:planId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const { rows: planRows } = await db.query(
      `${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ? AND tp.member_id = ? AND tp.gym_id = ? AND tp.status != 'deleted'`,
      [planId, memberId, gymId],
    );
    if (planRows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    const src = planRows[0];

    const newPlanId = await db.transaction(async (tx) => {
      const { insertId: newId } = await tx.query(
        `INSERT INTO member_training_plans (gym_id, member_id, template_id, name, description, member_notes, status, start_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', CURRENT_DATE(), ?)`,
        [gymId, memberId, src.template_id, `${src.name} (copy)`, src.description, src.member_notes ?? null, actor],
      );
      // #4011 stage 3: the copy carries every language of the plan's texts.
      await copyTrainingPlanTranslations(tx, planId, newId);
      await copyPlanContentsTx(tx, gymId, gymMembershipId, newId, src);
      return newId;
    });
    const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [newPlanId]);
    recordAudit(req, { action: 'create', entityType: 'training_plan', entityId: newPlanId,
      next: { duplicated_from: planId, member_id: memberId } });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// Duplicate an exercise item at the end of the same block.
trainingPlansRouter.post('/:planId/workouts/:workoutId/blocks/:blockId/exercises/:exId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { workoutId, blockId, exId } = req.params as { workoutId: string; blockId: string; exId: string };
  try {
    if (!(await blockExists(blockId, workoutId, gymId))) return res.status(404).json({ error: 'Block not found' });
    const { insertId } = await db.query(
      `INSERT INTO workout_exercises
        (gym_id, workout_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo, notes, modified_by_membership_id)
       SELECT we.gym_id, we.workout_block_id, we.exercise_id,
              we.base_exercise_id,
              (SELECT COALESCE(MAX(position), 0) + 1 FROM workout_exercises WHERE workout_block_id = ?),
              we.min_reps, we.max_reps, we.sets, we.rest_seconds, we.tempo, we.notes, ?
       FROM workout_exercises we
       WHERE we.id = ? AND we.workout_block_id = ? AND we.gym_id = ? AND we.deleted_at IS NULL`,
      [blockId, gymMembershipId, exId, blockId, gymId],
    );
    if (!insertId) return res.status(404).json({ error: 'Exercise item not found' });
    const { rows } = await db.query(
      `SELECT we.*, COALESCE(we.base_exercise_id, we.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_exercises we JOIN exercise_catalogue e ON e.id = COALESCE(we.base_exercise_id, we.exercise_id) WHERE we.id = ?`,
      [insertId],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_exercise', entityId: insertId, next: rows[0] });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// #1969: Edit on an active assigned plan works on a Draft copy; the original is untouched
// until the draft is published. Idempotent: an open draft of the plan is returned as is.
// #3547: Edit on a Completed plan does the same — the Completed record is never reopened or
// edited; the Draft copy (`draft_of_plan_id` = the Completed plan) is resumed on the next Edit
// and, when activated, replaces the member's active plan (activateDraftTrainingPlanTx()).
const EDITABLE_AS_DRAFT = new Set(['active', 'completed', 'cancelled']);

trainingPlansRouter.post('/:planId/edit-draft', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const { rows: planRows } = await db.query(
      `${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ? AND tp.member_id = ? AND tp.gym_id = ? AND tp.status != 'deleted'`,
      [planId, memberId, gymId],
    );
    if (planRows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    const src = planRows[0];
    if (!EDITABLE_AS_DRAFT.has(src.status)) return res.status(409).json({ error: 'Only an active or completed training plan can be edited as a new version' });

    const { rows: existing } = await db.query(
      "SELECT id FROM member_training_plans WHERE draft_of_plan_id = ? AND gym_id = ? AND status = 'draft'",
      [planId, gymId],
    );
    // #3409: a plan that started on the gym's today is edited in place — the response is the plan
    // itself (no draft_of_plan_id), so the client saves it with the ordinary PUT and asks no
    // confirmation. A draft opened before this rule existed is still resumed rather than orphaned.
    if (!existing[0] && src.status === 'active') {
      const { rows: gymRows } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
      const today = gymToday(new Date(), gymRows[0]?.time_zone ?? 'Europe/Madrid');
      if (isSameDayEdit(src.start_date, today)) return res.status(200).json(src);
    }
    let draftId: number = existing[0]?.id;
    let created = false;
    if (!draftId) {
      draftId = await db.transaction(async (tx) => {
        const { rows: lock } = await tx.query(
          "SELECT status FROM member_training_plans WHERE id = ? AND gym_id = ? FOR UPDATE", [planId, gymId]);
        if (!EDITABLE_AS_DRAFT.has(lock[0]?.status)) throw Object.assign(new Error('Only an active or completed training plan can be edited as a new version'), { status: 409 });
        const { rows: again } = await tx.query(
          "SELECT id FROM member_training_plans WHERE draft_of_plan_id = ? AND gym_id = ? AND status = 'draft'", [planId, gymId]);
        if (again[0]) return again[0].id as number;
        created = true;
        const { insertId } = await tx.query(
          `INSERT INTO member_training_plans (gym_id, member_id, template_id, name, description, member_notes, status, start_date, draft_of_plan_id, created_by)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', CURRENT_DATE(), ?, ?)`,
          [gymId, memberId, src.template_id, baseTrainingPlanName(src.name), src.description, src.member_notes ?? null, planId, actor],
        );
        // #4011 stage 3: the version's Draft carries every language of the plan's texts.
        await copyTrainingPlanTranslations(tx, planId, insertId);
        await copyPlanContentsTx(tx, gymId, gymMembershipId, insertId, src);
        return insertId;
      });
    }
    const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [draftId]);
    if (created) recordAudit(req, { action: 'create', entityType: 'training_plan', entityId: draftId, next: { draft_of: planId, member_id: memberId } });
    res.status(created ? 201 : 200).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// #4666: Cancel on a version Draft (#4665's rule for Assigned Training Plans). A Draft whose content
// (workouts, blocks, exercises, workout translations) and texts in every language are still its
// source plan's is hard-deleted with its whole tree and its audit rows, so an unchanged edit session
// leaves no trace; a Draft that differs is left as it is and the Admin applies its own Cancel rule
// to it (#1969/#3547). The source plan is only read. Answers `{ discarded }` either way.
trainingPlansRouter.post('/:planId/discard-draft', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const result = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        'SELECT id, status, draft_of_plan_id FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ? FOR UPDATE',
        [planId, memberId, gymId],
      );
      const draft = rows[0];
      if (!draft || draft.status === 'deleted') throw Object.assign(new Error('Training plan not found'), { status: 404 });
      if (draft.status !== 'draft' || draft.draft_of_plan_id == null) {
        throw Object.assign(new Error('Only the Draft of an edit session can be discarded'), { status: 409, code: 'not_a_version_draft' });
      }
      const sourceId = draft.draft_of_plan_id;
      const unchanged = sameAssignedPlanContent(await loadTrainingPlanContent(tx, draft.id), await loadTrainingPlanContent(tx, sourceId))
        && sameAssignedPlanContent(await loadTrainingPlanTexts(tx, draft.id), await loadTrainingPlanTexts(tx, sourceId));
      if (!unchanged) return { discarded: false };
      // Workouts, blocks, exercises and every translation go with it (ON DELETE CASCADE).
      await tx.query('DELETE FROM member_training_plans WHERE id = ? AND gym_id = ?', [draft.id, gymId]);
      await tx.query(
        "DELETE FROM audit_logs WHERE gym_id = ? AND entity_type = 'training_plan' AND entity_id = ?", [gymId, String(draft.id)]);
      return { discarded: true };
    });
    res.json(result);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(err.code ? { error: err.message, code: err.code } : { error: err.message });
    next(err);
  }
});

// #1969: Save on the draft. One transaction ends the current version yesterday (completed, renamed
// with its date range) and activates the draft from today with no end date. Since #3477 the
// transaction is activateDraftTrainingPlanTx(), shared with POST /activate.
trainingPlansRouter.post('/:planId/publish-version', requireModuleWrite('TRAINING'), (req, res, next) =>
  activateRoute(req, res, next, true));

// #3477: what Activate would do, for its confirmation (the plan it completes, the start date).
trainingPlansRouter.get('/:planId/activation', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const preview = await loadActivationPreview(gymId, memberId, planId, await gymLocalToday(gymId));
    if (!preview) return res.status(404).json({ error: 'Training plan not found' });
    res.json(preview);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

// #3477: ⋮ → Activate (and Save → Activate) on a Draft Assigned Training Plan.
trainingPlansRouter.post('/:planId/activate', requireModuleWrite('TRAINING'), (req, res, next) =>
  activateRoute(req, res, next, false));

async function activateRoute(req: any, res: any, next: any, versionOnly: boolean) {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId, planId } = req.params as { memberId: string; planId: string };
  try {
    const today = await gymLocalToday(gymId);
    assertStartsToday(req.body?.start_date, today);
    // #4723: completing the member's active plan needs `confirm: true`; without it, 409.
    const result = await db.transaction((tx) =>
      activateDraftTrainingPlanTx(tx, { gymId, memberId, planId, actor, today, confirm: req.body?.confirm === true, versionOnly }));
    if (result.updatedInPlaceId != null) {
      // #3870: only metadata changed — the source plan was updated and the Draft discarded.
      const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [result.updatedInPlaceId]);
      recordAudit(req, { action: 'update', entityType: 'training_plan', entityId: result.updatedInPlaceId, next: rows[0] });
      recordAudit(req, { action: 'delete', entityType: 'training_plan', entityId: planId, next: { reason: 'metadata_only_edit', updated_plan_id: result.updatedInPlaceId } });
      return res.json({ ...rows[0], updated_in_place: true, previous_plan_id: null, previous_plan_name: null });
    }
    const { rows } = await db.query(`${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ?`, [planId]);
    recordAudit(req, { action: 'status_change', entityType: 'training_plan', entityId: planId,
      previous: { status: 'draft' }, next: { status: 'active', replaces: result.previousIds, start_date: result.startDate } });
    res.json({ ...rows[0], previous_plan_id: result.previousIds[0] ?? null, previous_plan_name: result.previousName });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(trainingPlanErrorBody(err));
    next(err);
  }
}
