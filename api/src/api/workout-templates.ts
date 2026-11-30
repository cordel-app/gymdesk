import {
  copyWorkoutTemplateDescriptionTranslations,
  parseWorkoutTemplateDescriptionTranslations,
  replaceWorkoutTemplateDescriptionTranslations,
  syncWorkoutTemplateDescriptionTranslationsFromBase,
  workoutTemplateDescriptionColumns,
} from '../domain/workoutTemplateDescriptionTranslations';
import { Router } from 'express';
import { effectiveImageUrlSql, effectiveImageThumbnailUrlSql, exerciseGenderImagePairsSql, exerciseGenderImageColumnsSql, effectiveVideoPosterSql, effectiveVideoUrlSql } from '../domain/effectiveExerciseImage';
import { db, Tx } from '../infra/db';
import { parseBlockResultUnit } from '../domain/blockResultUnits';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { getReferences } from '../domain/references';
import { insertAndFetch } from '../infra/db-helpers';
import { localizedExerciseNameSql } from '../domain/exerciseTranslations';
import { BASE_LOCALE, getRequestLocale, SUPPORTED_LOCALES, SupportedLocale, TRANSLATABLE_LOCALES } from '../infra/locale';
import {
  copyWorkoutTemplateTranslations,
  parseWorkoutTemplateTranslations,
  replaceWorkoutTemplateTranslations,
  withWorkoutTemplateTranslations,
  workoutTemplateNameColumns,
  workoutTemplateNameSearchSql,
} from '../domain/workoutTemplateTranslations';
import { resolveRequestActor } from '../domain/auditActor';
import { templateSource, workoutTemplateResyncChanges } from '../domain/workoutTemplateSync';
import { CascadeImportError, importWorkoutTemplatesCascade, planWorkoutTemplateImport } from './workout-template-cascade';
import { workoutTemplateEditSessionRouter } from './workout-template-edit-session';

/**
 * #55: WorkoutTemplate -> WorkoutTemplateBlock -> WorkoutTemplateExercise.
 * Reusable session hierarchy, independently CRUD-able, referenced by
 * TrainingPlanTemplate via the training_plan_template_workouts junction
 * (see training-plan-templates.ts) and cloned into Workout/WorkoutBlock/
 * WorkoutExercise on assignment (see training-plans.ts).
 *
 * #62: templates carry a status (active/inactive/deleted). Soft delete sets
 * status='deleted' together with deleted_at; deleted_at IS NULL stays the
 * canonical read filter. Selectors pass ?status=active so inactive templates
 * are kept out of new associations.
 */

export const workoutTemplatesRouter = Router();

// #3485: Edit mode's checkpoint (start, Cancel restores, Save drops).
workoutTemplatesRouter.use(workoutTemplateEditSessionRouter('gym'));

const BLOCK_TYPES = ['Standard', 'Superset', 'Triset', 'GiantSet', 'Circuit', 'EMOM', 'AMRAP', 'Tabata'];
// null = unlimited
const BLOCK_TYPE_MAX_EXERCISES: Record<string, number | null> = {
  Standard: 1, Superset: 2, Triset: 3,
  GiantSet: null, Circuit: null, EMOM: null, AMRAP: null, Tabata: null,
};
const SETTABLE_STATUSES = ['active', 'inactive'];

// GET / list sorting: map the public sort key to a safe column (never interpolate raw input).
const SORT_COLUMNS: Record<string, string> = {
  name: 'wt.name',
  created_at: 'wt.created_at',
  status: 'wt.status',
};
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

async function templateExists(id: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM workout_templates WHERE id = ? AND (gym_id = ? OR gym_id IS NULL) AND deleted_at IS NULL',
    [id, gymId],
  );
  return rows.length > 0;
}

async function isBaseTemplate(id: string): Promise<boolean> {
  const { rows } = await db.query('SELECT gym_id FROM workout_templates WHERE id = ?', [id]);
  return rows.length > 0 && rows[0].gym_id === null;
}

async function blockExists(blockId: string, templateId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM workout_template_blocks WHERE id = ? AND workout_template_id = ? AND (gym_id = ? OR gym_id IS NULL) AND deleted_at IS NULL',
    [blockId, templateId, gymId],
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
      rest_seconds: number | null; tempo: string | null;
      result_type_id: number | null; target_value: number | null; min_value: number | null;
      max_value: number | null; unit: string | null }
  | string
{
  const exerciseId = Number(body.exercise_id);
  if (!Number.isInteger(exerciseId) || exerciseId <= 0) return 'exercise_id is required';
  const toIntOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
  const toFloatOrNull = (v: unknown) => (v == null || v === '' ? null : parseFloat(String(v)));
  const tempo = body.tempo as string | null | undefined;
  const unit = body.unit as string | null | undefined;
  return {
    exercise_id: exerciseId,
    min_reps: toIntOrNull(body.min_reps),
    max_reps: toIntOrNull(body.max_reps),
    sets: toIntOrNull(body.sets),
    rest_seconds: toIntOrNull(body.rest_seconds),
    tempo: tempo?.trim() || null,
    result_type_id: toIntOrNull(body.result_type_id),
    target_value: toFloatOrNull(body.target_value),
    min_value: toFloatOrNull(body.min_value),
    max_value: toFloatOrNull(body.max_value),
    unit: unit?.trim() || null,
  };
}

async function reorder(tx: Tx, table: string, parentColumn: string, parentId: string, orderedIds: number[]) {
  await tx.query(`UPDATE ${table} SET position = position + 1000000 WHERE ${parentColumn} = ?`, [parentId]);
  for (let i = 0; i < orderedIds.length; i++) {
    await tx.query(`UPDATE ${table} SET position = ? WHERE id = ? AND ${parentColumn} = ?`, [i + 1, orderedIds[i], parentId]);
  }
}

/**
 * #3335: copies one template's blocks and their exercises onto another — the
 * one content copy Duplicate, Clone and Import share. A System template's
 * exercises are Base Exercises (`base_exercise_id`) and the copy keeps naming
 * them; the cascade that imports those exercises too is #3339's.
 */
export async function copyTemplateBlocksTx(tx: Tx, gymId: string, sourceId: number | string, targetId: number | string) {
  const { rows: blocks } = await tx.query(
    'SELECT * FROM workout_template_blocks WHERE workout_template_id = ? AND deleted_at IS NULL ORDER BY position ASC',
    [sourceId],
  );
  for (const block of blocks) {
    const { insertId: newBlockId } = await tx.query(
      `INSERT INTO workout_template_blocks
        (gym_id, workout_template_id, position, name, description, type,
         rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, targetId, block.position, block.name, block.description, block.type,
       block.rounds, block.duration_seconds, block.work_seconds, block.rest_seconds, block.is_optional, block.notes, block.result_unit ?? null],
    );
    const { rows: exercises } = await tx.query(
      'SELECT * FROM workout_template_exercises WHERE workout_template_block_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [block.id],
    );
    for (const ex of exercises) {
      await tx.query(
        `INSERT INTO workout_template_exercises
          (gym_id, workout_template_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo,
           result_type_id, target_value, min_value, max_value, unit)
         VALUES (?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, newBlockId, ex.exercise_id ?? null, ex.base_exercise_id ?? null, ex.position, ex.min_reps, ex.max_reps, ex.sets, ex.rest_seconds, ex.tempo,
         ex.result_type_id ?? null, ex.target_value ?? null, ex.min_value ?? null, ex.max_value ?? null, ex.unit ?? null],
      );
    }
  }
}

/** #3335: the number of live blocks, derived on read and never stored. */
const NUM_BLOCKS_SQL = `(SELECT COUNT(*) FROM workout_template_blocks wtb
               WHERE wtb.workout_template_id = wt.id AND wtb.deleted_at IS NULL)`;
/** #3604: every read carries `display_name` (localized) and the `translations` map. */
const listColumns = (locale: SupportedLocale) =>
  `wt.*, ${NUM_BLOCKS_SQL} AS num_blocks, ${NUM_BLOCKS_SQL} AS blocks_count, ${workoutTemplateNameColumns('wt', locale)}, ${workoutTemplateDescriptionColumns('wt', locale)}`;

/** #3335: every gym row reports a derived `source` (`system` | `custom`), never stored. */
function withSource<T extends { cloned_from_id?: number | null; num_blocks?: unknown; blocks_count?: unknown }>(row: T) {
  const out: any = { ...withWorkoutTemplateTranslations(row as any), source: templateSource(row.cloned_from_id) };
  if (row.num_blocks != null) out.num_blocks = Number(row.num_blocks);
  if (row.blocks_count != null) out.blocks_count = Number(row.blocks_count);
  return out;
}

async function readListRow(id: number | string, locale: SupportedLocale) {
  const { rows } = await db.query(`SELECT ${listColumns(locale)} FROM workout_templates wt WHERE wt.id = ?`, [id]);
  return rows[0] ? withSource(rows[0]) : undefined;
}

/** #3604: replace a copy's translations with its System template's. */
async function syncTranslationsFromBase(tx: Tx, baseId: number | string, copyId: number | string): Promise<void> {
  await tx.query('DELETE FROM workout_template_translations WHERE workout_template_id = ?', [copyId]);
  await copyWorkoutTemplateTranslations(tx, baseId, copyId);
}

/* ---- WorkoutTemplate ---- */

/**
 * #63: with limit/offset the response is the paginated { items, total, limit,
 * offset } shape with name/created_by/status filters and sorting (mirrors
 * GET /training-plan-templates). Without them it stays the legacy plain array
 * ordered by name — the Training Plan editor's workout selector depends on it.
 */
workoutTemplatesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const status = req.query.status as string | undefined;
  if (status && !SETTABLE_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${SETTABLE_STATUSES.join(', ')}` });
  }
  const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  // #1182: created_by is the plain-text actor snapshot, so the filter is its exact text.
  const createdBy = typeof req.query.created_by === 'string' && req.query.created_by !== ''
    ? req.query.created_by : null;
  const paginated = req.query.limit !== undefined || req.query.offset !== undefined;
  const sortKey = typeof req.query.sort === 'string' && req.query.sort in SORT_COLUMNS ? req.query.sort : 'name';
  const dir = req.query.dir === 'desc' ? 'DESC' : 'ASC';
  // limit/offset are validated integers — interpolated because mysql2 prepared
  // statements don't accept placeholders in LIMIT reliably.
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? DEFAULT_LIMIT), 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
  const locale = getRequestLocale(req);
  try {
    const where: string[] = ['(wt.gym_id = ? OR wt.gym_id IS NULL)', 'wt.deleted_at IS NULL'];
    const params: (string | number)[] = [gymId];
    if (status) { where.push('wt.status = ?'); params.push(status); }
    // #3604: the name filter matches the base name or any translation.
    if (name) { where.push(workoutTemplateNameSearchSql('wt')); params.push(`%${name}%`, `%${name}%`); }
    if (createdBy !== null) { where.push('wt.created_by = ?'); params.push(createdBy); }
    const whereSql = where.join(' AND ');

    if (!paginated) {
      const { rows } = await db.query(
        `SELECT wt.*, ${workoutTemplateNameColumns('wt', locale)}, ${workoutTemplateDescriptionColumns('wt', locale)} FROM workout_templates wt WHERE ${whereSql} ORDER BY wt.name ASC`,
        params,
      );
      return res.json(rows.map(withWorkoutTemplateTranslations));
    }

    // #3335 §4: the Workout Templates section lists the gym's own templates
    // only — custom and imported. System templates are read through GET /base
    // and imported. The plain array above stays the Training Plan editor's
    // selector, which still names System workouts until #3337's cascade.
    const listWhere = whereSql.replace('(wt.gym_id = ? OR wt.gym_id IS NULL)', 'wt.gym_id = ?');
    const { rows: countRows } = await db.query(
      `SELECT COUNT(*) AS total FROM workout_templates wt WHERE ${listWhere}`,
      params,
    );
    const { rows } = await db.query(
      `SELECT ${listColumns(locale)}
       FROM workout_templates wt
       WHERE ${listWhere}
       ORDER BY ${SORT_COLUMNS[sortKey]} ${dir} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    res.json({ items: rows.map(withSource), total: Number(countRows[0].total), limit, offset });
  } catch (err) {
    next(err);
  }
});

/**
 * #3604 stage 3: the languages a Workout Template's name and description are
 * entered in, for the Admin's globe editor. `GET /exercises/locales`' contract;
 * registered before `/:id`.
 */
workoutTemplatesRouter.get('/locales', (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

// Distinct authors of this gym's non-deleted templates — populates the Created By filter.
workoutTemplatesRouter.get('/created-by-options', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT wt.created_by AS name
       FROM workout_templates wt
       WHERE wt.gym_id = ? AND wt.deleted_at IS NULL AND wt.created_by IS NOT NULL
       ORDER BY wt.created_by ASC`,
      [gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

/**
 * #3335: the System Workout Templates a gym may import, each with the gym's own
 * copy (`imported_template_id`, matched by provenance, else by name — the
 * Exercises import's rule), NULL when the gym has none. `?name=` narrows it for
 * the Import modal's search. Gym-facing, like GET /exercises/base.
 */
workoutTemplatesRouter.get('/base', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  try {
    const params: (string | number)[] = [gymId];
    let nameSql = '';
    if (name) { nameSql = ` AND ${workoutTemplateNameSearchSql('wt')}`; params.push(`%${name}%`, `%${name}%`); }
    const { rows } = await db.query(
      `SELECT ${listColumns(getRequestLocale(req))},
              (SELECT g.id FROM workout_templates g
                WHERE g.gym_id = ? AND g.deleted_at IS NULL
                  AND (g.cloned_from_id = wt.id OR g.name = wt.name)
                ORDER BY (g.cloned_from_id = wt.id) DESC, g.id ASC LIMIT 1) AS imported_template_id
         FROM workout_templates wt
        WHERE wt.gym_id IS NULL AND wt.status = 'active' AND wt.deleted_at IS NULL${nameSql}
        ORDER BY wt.name ASC`,
      params,
    );
    res.json(rows.map((r: any) => {
      const { source: _source, ...rest } = withSource(r);
      return rest;
    }));
  } catch (err) {
    next(err);
  }
});

const MAX_IMPORT_IDS = 100;

function parseImportIds(raw: unknown): number[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return 'baseTemplateIds must be a non-empty array';
  if (raw.length > MAX_IMPORT_IDS) return `baseTemplateIds may hold at most ${MAX_IMPORT_IDS} ids`;
  if (!raw.every((v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0)) {
    return 'baseTemplateIds must hold positive integer ids';
  }
  return [...new Set(raw as number[])];
}

/**
 * #3339: what importing the selected System Workout Templates would do —
 * the templates created (or already held, left untouched) and the Base
 * Exercises the gym is missing, each once across the selection. Writes
 * nothing; `POST /import` executes the same plan (`workout-template-cascade.ts`).
 */
workoutTemplatesRouter.post('/import/preview', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const ids = parseImportIds(req.body?.baseTemplateIds);
  if (typeof ids === 'string') return res.status(400).json({ error: ids });
  try {
    res.json(await planWorkoutTemplateImport(db, gymId, ids, getRequestLocale(req)));
  } catch (err: any) {
    if (err instanceof CascadeImportError) return res.status(400).json({ error: err.message, invalid_ids: err.invalid_ids });
    next(err);
  }
});

/**
 * #3335, cascading since #3339: imports System Workout Templates into the gym,
 * as POST /exercises/import does. Each becomes an `active` gym template under
 * the System name with `cloned_from_id` set and its blocks and exercises
 * copied; one the gym already has (by provenance or by name) is reported under
 * `skipped` and left as it is. In the same transaction the Base Exercises the
 * new copies name and the gym lacks are imported, and every exercise of a new
 * copy is re-pointed at the gym's own Exercise. An id that is not an active
 * System template refuses the whole batch.
 */
workoutTemplatesRouter.post('/import', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const ids = parseImportIds(req.body?.baseTemplateIds);
  if (typeof ids === 'string') return res.status(400).json({ error: ids });
  try {
    const result = await db.transaction((tx) => importWorkoutTemplatesCascade(tx, gymId, ids, getRequestLocale(req), actor));
    for (const id of result.exercises.imported) {
      recordAudit(req, { action: 'create', entityType: 'exercise', entityId: id });
    }
    for (const newId of result.imported) {
      recordAudit(req, { action: 'create', entityType: 'workout_template', entityId: newId });
    }
    res.status(201).json(result);
  } catch (err: any) {
    if (err instanceof CascadeImportError) return res.status(400).json({ error: err.message, invalid_ids: err.invalid_ids });
    next(err);
  }
});

/** #62: where this template is used (non-deleted training plan templates). */
workoutTemplatesRouter.get('/:id/references', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    res.json(await getReferences('workout_template', gymId, Number(req.params.id)));
  } catch (err) { next(err); }
});

workoutTemplatesRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  try {
    // MySQL's JSON_ARRAYAGG has no ORDER BY of its own — aggregate over a
    // derived table pre-sorted by position instead.
    const { rows } = await db.query(
      `SELECT wt.*, ${workoutTemplateNameColumns('wt', getRequestLocale(req))}, ${workoutTemplateDescriptionColumns('wt', getRequestLocale(req))},
        (SELECT JSON_ARRAYAGG(item) FROM (
          SELECT JSON_OBJECT(
              'id', b.id, 'position', b.position, 'name', b.name, 'description', b.description,
              'type', b.type, 'rounds', b.rounds,
              'duration_seconds', b.duration_seconds, 'work_seconds', b.work_seconds, 'rest_seconds', b.rest_seconds,
              'is_optional', b.is_optional, 'notes', b.notes, 'result_unit', b.result_unit,
              'exercises', (SELECT JSON_ARRAYAGG(item) FROM (
                SELECT JSON_OBJECT(
                    'id', wte.id, 'position', wte.position, 'exercise_id', COALESCE(wte.base_exercise_id, wte.exercise_id),
                    'exercise_name', ${localizedExerciseNameSql('e', getRequestLocale(req))},
                    'exercise_image_url', ${effectiveImageUrlSql('e')}, 'exercise_image_thumbnail_url', ${effectiveImageThumbnailUrlSql('e')}, ${exerciseGenderImagePairsSql('e')}, 'exercise_video_url', ${effectiveVideoUrlSql('e')}, 'exercise_video_thumbnail_url', ${effectiveVideoPosterSql('e')},
                    'min_reps', wte.min_reps, 'max_reps', wte.max_reps,
                    'sets', wte.sets, 'rest_seconds', wte.rest_seconds, 'tempo', wte.tempo,
                    'result_type_id', wte.result_type_id, 'result_type_slug', rt.slug, 'result_type_name', rt.name,
                    'target_value', wte.target_value, 'min_value', wte.min_value, 'max_value', wte.max_value,
                    'unit', wte.unit) AS item
                FROM workout_template_exercises wte
                JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id)
                LEFT JOIN result_types rt ON rt.id = wte.result_type_id
                WHERE wte.workout_template_block_id = b.id AND wte.deleted_at IS NULL
                ORDER BY wte.position
              ) t2)
            ) AS item
          FROM workout_template_blocks b WHERE b.workout_template_id = wt.id AND b.deleted_at IS NULL
          ORDER BY b.position
        ) t1) AS blocks
       FROM workout_templates wt
       WHERE wt.id = ? AND (wt.gym_id = ? OR wt.gym_id IS NULL) AND wt.deleted_at IS NULL`,
      [id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Workout template not found' });
    res.json(withWorkoutTemplateTranslations(rows[0]));
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, description, status, notes } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
  if (status && !SETTABLE_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${SETTABLE_STATUSES.join(', ')}` });
  }
  const { translations, error: translationsError } = parseWorkoutTemplateTranslations(req.body);
  if (translationsError) return res.status(400).json({ error: translationsError });
  const { descriptionTranslations, error: descriptionTranslationsError } = parseWorkoutTemplateDescriptionTranslations(req.body);
  if (descriptionTranslationsError) return res.status(400).json({ error: descriptionTranslationsError });
  try {
    let createdId: number;
    await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO workout_templates
          (gym_id, name, description, status, notes, created_by,
           modified_at, modified_by)
         VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
        [gymId, name.trim(), description ?? null, status ?? 'active', notes ?? null,
         actor, actor],
      );
      createdId = insertId;
      if (translations) await replaceWorkoutTemplateTranslations(tx, insertId, translations);
      if (descriptionTranslations) await replaceWorkoutTemplateDescriptionTranslations(tx, insertId, descriptionTranslations);
    });
    const row = await readListRow(createdId!, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'workout_template', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err: any) {
    next(err);
  }
});

workoutTemplatesRouter.put('/:id', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  if (await isBaseTemplate(id)) {
    return res.status(403).json({ error: 'Base workout templates can only be modified by Cordel administrators.' });
  }
  const { name, description, status, notes } = req.body;
  if (status && !SETTABLE_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${SETTABLE_STATUSES.join(', ')}` });
  }
  const { translations, error: translationsError } = parseWorkoutTemplateTranslations(req.body);
  if (translationsError) return res.status(400).json({ error: translationsError });
  const { descriptionTranslations, error: descriptionTranslationsError } = parseWorkoutTemplateDescriptionTranslations(req.body);
  if (descriptionTranslationsError) return res.status(400).json({ error: descriptionTranslationsError });
  try {
    const rowCount = await db.transaction(async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE workout_templates
          SET name = COALESCE(?, name),
              description = IF(?, ?, description),
              status = COALESCE(?, status),
              notes = IF(?, ?, notes),
              modified_at = UTC_TIMESTAMP(),
              modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [name?.trim() ?? null,
       'description' in req.body ? 1 : 0, description ?? null,
       status ?? null,
       'notes' in req.body ? 1 : 0, notes ?? null,
       actor,
       id, gymId],
    );
    if (rowCount > 0 && translations) await replaceWorkoutTemplateTranslations(tx, id, translations);
    if (rowCount > 0 && descriptionTranslations) await replaceWorkoutTemplateDescriptionTranslations(tx, id, descriptionTranslations);
    return rowCount;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Workout template not found' });
    const row = await readListRow(id, getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'workout_template', entityId: id, next: row });
    res.json(row);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.delete('/:id', requireModuleWrite('TRAINING'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  if (await isBaseTemplate(id)) {
    return res.status(403).json({ error: 'Base workout templates can only be modified by Cordel administrators.' });
  }
  const { rowCount } = await db.query(
    `UPDATE workout_templates
        SET deleted_at = UTC_TIMESTAMP(), status = 'deleted',
            deleted_by = ?
     WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [actor, id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Workout template not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout_template', entityId: id });
  res.status(204).send();
});

workoutTemplatesRouter.post('/:id/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const { rows: srcRows } = await db.query(
      'SELECT * FROM workout_templates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [id, gymId],
    );
    if (srcRows.length === 0) return res.status(404).json({ error: 'Workout template not found' });
    const src = srcRows[0];

    let copyName = `${src.name} (Copy)`;
    const { rows: existing } = await db.query(
      'SELECT name FROM workout_templates WHERE gym_id = ? AND name LIKE ? AND deleted_at IS NULL',
      [gymId, `${src.name} (Copy%`],
    );
    if (existing.length > 0) {
      copyName = `${src.name} (Copy ${existing.length + 1})`;
    }

    let createdId: number;
    await db.transaction(async (tx) => {
      const { insertId: newId } = await tx.query(
        `INSERT INTO workout_templates
          (gym_id, name, description, status, notes, created_by,
           modified_at, modified_by)
         VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
        [gymId, copyName, src.description ?? null, src.status, src.notes ?? null,
         actor, actor],
      );
      createdId = newId;
      await copyTemplateBlocksTx(tx, gymId, id, newId);
      await copyWorkoutTemplateTranslations(tx, id, newId);
      await copyWorkoutTemplateDescriptionTranslations(tx, id, newId);
    });
    const created = await readListRow(createdId!, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'workout_template', entityId: createdId!, next: created });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/:id/clone', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const { rows: srcRows } = await db.query(
      'SELECT * FROM workout_templates WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
      [id],
    );
    if (srcRows.length === 0) return res.status(404).json({ error: 'Base workout template not found' });
    const src = srcRows[0];
    const copyName = `${src.name} (Copy)`;

    let createdId: number;
    await db.transaction(async (tx) => {
      const { insertId: newId } = await tx.query(
        `INSERT INTO workout_templates
          (gym_id, name, description, status, notes, created_by,
           modified_at, modified_by, cloned_from_id)
         VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?)`,
        [gymId, copyName, src.description ?? null, 'active', src.notes ?? null,
         actor, actor, id],
      );
      createdId = newId;
      await copyTemplateBlocksTx(tx, gymId, id, newId);
      await copyWorkoutTemplateTranslations(tx, id, newId);
      await copyWorkoutTemplateDescriptionTranslations(tx, id, newId);
    });
    const created = await readListRow(createdId!, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'workout_template', entityId: createdId!, next: created });
    res.status(201).json(created);
  } catch (err) { next(err); }
});

/**
 * #3335: "Resync with System", as the Exercises resync (#2302) and the Training
 * Plan Templates' (#3334): the System template's name, description and notes
 * move onto the gym's copy. The copy's blocks and exercises are the gym's own
 * once imported and are never replaced.
 */
workoutTemplatesRouter.post('/:id/resync-with-system', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { id } = req.params as { id: string };
  try {
    const { rows: own } = await db.query(
      'SELECT id, name, description, notes, cloned_from_id FROM workout_templates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [id, gymId],
    );
    if (own.length === 0) return res.status(404).json({ error: 'Workout template not found' });
    const copy = own[0];
    if (copy.cloned_from_id == null) {
      return res.status(400).json({ code: 'no_base_template', error: 'This template was not imported from the System catalogue.' });
    }
    const { rows: baseRows } = await db.query(
      'SELECT id, name, description, notes FROM workout_templates WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
      [copy.cloned_from_id],
    );
    if (baseRows.length === 0) {
      return res.status(409).json({ code: 'base_unavailable', error: 'The originating System template no longer exists.' });
    }
    const base = baseRows[0];
    const changed = workoutTemplateResyncChanges(copy, base);
    if (changed.length === 0) return res.json({ updated: [], message: 'up_to_date' });
    if (changed.includes('name')) {
      const { rows: taken } = await db.query(
        'SELECT id FROM workout_templates WHERE gym_id = ? AND deleted_at IS NULL AND name = ? AND id <> ? LIMIT 1',
        [gymId, base.name, copy.id],
      );
      if (taken.length > 0) {
        return res.status(409).json({ code: 'name_taken', error: 'Another template in this gym already uses the System name.' });
      }
    }
    const actor = resolveRequestActor(ctx);
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE workout_templates SET name = ?, description = ?, notes = ?,
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`,
        [base.name, base.description ?? null, base.notes ?? null, actor, copy.id, gymId],
      );
      // #3604: the translations travel with the name they translate.
      if (changed.includes('name')) await syncTranslationsFromBase(tx, base.id, copy.id);
      // #3604 stage 2: the System description always moves onto the copy, so its translations do too.
      await syncWorkoutTemplateDescriptionTranslationsFromBase(tx, base.id, copy.id);
    });
    const template = await readListRow(copy.id, getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'workout_template', entityId: copy.id, previous: copy, next: template });
    res.json({ updated: changed, template });
  } catch (err) {
    next(err);
  }
});

/* ---- WorkoutTemplateBlock ---- */

workoutTemplatesRouter.get('/:id/blocks', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  try {
    if (!(await templateExists(id, gymId))) return res.status(404).json({ error: 'Workout template not found' });
    const { rows } = await db.query(
      'SELECT * FROM workout_template_blocks WHERE workout_template_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [id, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/:id/blocks', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  if (!(await templateExists(id, gymId))) return res.status(404).json({ error: 'Workout template not found' });
  if (await isBaseTemplate(id)) return res.status(403).json({ error: 'Base workout templates can only be modified by Cordel administrators.' });
  const parsed = parseBlockBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_template_blocks WHERE workout_template_id = ?',
      [id],
    );
    const row = await insertAndFetch(
      `INSERT INTO workout_template_blocks
        (gym_id, workout_template_id, position, name, description, type,
         rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, id, posRows[0].next_position, parsed.name, parsed.description, parsed.type,
       parsed.rounds, parsed.duration_seconds, parsed.work_seconds, parsed.rest_seconds, parsed.is_optional, parsed.notes, parsed.result_unit ?? null,
       gymMembershipId],
      'SELECT * FROM workout_template_blocks WHERE id = ?',
      (blockId) => [blockId],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_template_block', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.put('/:id/blocks/reorder', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  if (!(await templateExists(id, gymId))) return res.status(404).json({ error: 'Workout template not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of block ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'workout_template_blocks', 'workout_template_id', id, order));
    const { rows } = await db.query(
      'SELECT * FROM workout_template_blocks WHERE workout_template_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [id, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

/**
 * #63: move a block to another workout template (tree-grid cross-template
 * drag-and-drop). Reparents the block and recompacts positions in both
 * templates in one transaction. position is 1-based within the target; omitted
 * → append at the end. Designed so future cross-parent moves (e.g. exercises)
 * can follow the same shape.
 */
workoutTemplatesRouter.put('/:id/blocks/:blockId/move', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  const targetId = Number(req.body.target_workout_template_id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ error: 'target_workout_template_id is required' });
  }
  if (String(targetId) === id) {
    return res.status(400).json({ error: 'target must differ from the current template; use reorder instead' });
  }
  const position = req.body.position == null ? null : Number(req.body.position);
  if (position !== null && (!Number.isInteger(position) || position < 1)) {
    return res.status(400).json({ error: 'position must be a positive integer' });
  }
  try {
    if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
    if (!(await templateExists(String(targetId), gymId))) {
      return res.status(400).json({ error: 'target_workout_template_id does not belong to this gym' });
    }
    // #3485: a block leaving or joining a template in Edit mode would escape its
    // checkpoint, so Cancel could not put either template back.
    const { rows: sessions } = await db.query(
      'SELECT 1 FROM workout_template_edit_checkpoints WHERE workout_template_id IN (?, ?) LIMIT 1',
      [id, targetId],
    );
    if (sessions.length > 0) {
      return res.status(409).json({ error: 'A template in Edit mode cannot move blocks to another template', code: 'edit_session_open' });
    }
    await db.transaction(async (tx) => {
      const { rows: sourceRows } = await tx.query(
        'SELECT id FROM workout_template_blocks WHERE workout_template_id = ? AND deleted_at IS NULL AND id != ? ORDER BY position',
        [id, blockId],
      );
      const { rows: targetRows } = await tx.query(
        'SELECT id FROM workout_template_blocks WHERE workout_template_id = ? AND deleted_at IS NULL ORDER BY position',
        [targetId],
      );
      const targetOrder = targetRows.map((r: { id: number }) => r.id);
      const insertAt = position === null ? targetOrder.length : Math.min(position - 1, targetOrder.length);
      targetOrder.splice(insertAt, 0, Number(blockId));
      // Park on a temporary high position first — (workout_template_id, position)
      // is unique, so landing directly on an occupied slot would collide.
      await tx.query(
        `UPDATE workout_template_blocks SET workout_template_id = ?, position = position + 2000000,
                modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
         WHERE id = ?`,
        [targetId, gymMembershipId, blockId],
      );
      if (sourceRows.length > 0) {
        await reorder(tx, 'workout_template_blocks', 'workout_template_id', id, sourceRows.map((r: { id: number }) => r.id));
      }
      await reorder(tx, 'workout_template_blocks', 'workout_template_id', String(targetId), targetOrder);
    });
    const { rows } = await db.query('SELECT * FROM workout_template_blocks WHERE id = ?', [blockId]);
    recordAudit(req, { action: 'update', entityType: 'workout_template_block', entityId: blockId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.put('/:id/blocks/:blockId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  if (!(await templateExists(id, gymId))) return res.status(404).json({ error: 'Workout template not found' });
  const parsed = parseBlockBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const maxEx = BLOCK_TYPE_MAX_EXERCISES[parsed.type];
    if (maxEx !== null) {
      const { rows: countRows } = await db.query(
        'SELECT COUNT(*) AS ex_count FROM workout_template_exercises WHERE workout_template_block_id = ? AND deleted_at IS NULL',
        [blockId],
      );
      if (countRows[0].ex_count > maxEx) {
        return res.status(422).json({
          error: 'MaximumExercisesExceeded',
          message: `Block type '${parsed.type}' allows a maximum of ${maxEx} exercises. Remove exercises first.`,
        });
      }
    }
    const { rowCount } = await db.query(
      `UPDATE workout_template_blocks SET
        name = ?, description = ?, type = ?, rounds = ?, duration_seconds = ?,
        work_seconds = ?, rest_seconds = ?, is_optional = ?, notes = ?, result_unit = ?,
        modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
       WHERE id = ? AND workout_template_id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [parsed.name, parsed.description, parsed.type, parsed.rounds, parsed.duration_seconds,
       parsed.work_seconds, parsed.rest_seconds, parsed.is_optional, parsed.notes, parsed.result_unit, gymMembershipId,
       blockId, id, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Block not found' });
    const { rows } = await db.query('SELECT * FROM workout_template_blocks WHERE id = ?', [blockId]);
    recordAudit(req, { action: 'update', entityType: 'workout_template_block', entityId: blockId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/:id/blocks/:blockId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
  try {
    const { rows: srcRows } = await db.query(
      'SELECT * FROM workout_template_blocks WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [blockId, gymId],
    );
    const src = srcRows[0];
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_pos FROM workout_template_blocks WHERE workout_template_id = ? AND deleted_at IS NULL',
      [id],
    );
    await db.transaction(async (tx) => {
      const { insertId: newBlockId } = await tx.query(
        `INSERT INTO workout_template_blocks
          (gym_id, workout_template_id, position, name, description, type,
           rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, id, posRows[0].next_pos, src.name, src.description, src.type,
         src.rounds, src.duration_seconds, src.work_seconds, src.rest_seconds, src.is_optional, src.notes, src.result_unit ?? null],
      );
      const { rows: exercises } = await tx.query(
        'SELECT * FROM workout_template_exercises WHERE workout_template_block_id = ? AND deleted_at IS NULL ORDER BY position ASC',
        [blockId],
      );
      for (const ex of exercises) {
        await tx.query(
          `INSERT INTO workout_template_exercises
            (gym_id, workout_template_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo,
             result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
           VALUES (?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, newBlockId, ex.exercise_id ?? null, ex.base_exercise_id ?? null, ex.position, ex.min_reps, ex.max_reps, ex.sets, ex.rest_seconds, ex.tempo,
           ex.result_type_id ?? null, ex.target_value ?? null, ex.min_value ?? null, ex.max_value ?? null, ex.unit ?? null, gymMembershipId],
        );
      }
      const { rows: newRows } = await tx.query('SELECT * FROM workout_template_blocks WHERE id = ?', [newBlockId]);
      recordAudit(req, { action: 'create', entityType: 'workout_template_block', entityId: newBlockId, next: newRows[0] });
      res.status(201).json(newRows[0]);
    });
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.delete('/:id/blocks/:blockId', requireModuleWrite('TRAINING'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  const { rowCount } = await db.query(
    'UPDATE workout_template_blocks SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND workout_template_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [blockId, id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Block not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout_template_block', entityId: blockId });
  res.status(204).send();
});

/* ---- WorkoutTemplateExercise ---- */

workoutTemplatesRouter.get('/:id/blocks/:blockId/exercises', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  try {
    if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
    const { rows } = await db.query(
      `SELECT wte.*, COALESCE(wte.base_exercise_id, wte.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_template_exercises wte
       JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id)
       WHERE wte.workout_template_block_id = ? AND wte.gym_id = ? AND wte.deleted_at IS NULL
       ORDER BY wte.position ASC`,
      [blockId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/:id/blocks/:blockId/exercises', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
  const parsed = parseExerciseItemBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: blockRows } = await db.query(
      `SELECT b.type, COUNT(wte.id) AS ex_count
       FROM workout_template_blocks b
       LEFT JOIN workout_template_exercises wte ON wte.workout_template_block_id = b.id AND wte.deleted_at IS NULL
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
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_template_exercises WHERE workout_template_block_id = ?',
      [blockId],
    );
    const row = await insertAndFetch(
      `INSERT INTO workout_template_exercises
        (gym_id, workout_template_block_id, exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo,
         result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, blockId, parsed.exercise_id, posRows[0].next_position, parsed.min_reps, parsed.max_reps,
       parsed.sets, parsed.rest_seconds, parsed.tempo,
       parsed.result_type_id, parsed.target_value, parsed.min_value, parsed.max_value, parsed.unit, gymMembershipId],
      `SELECT wte.*, COALESCE(wte.base_exercise_id, wte.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_template_exercises wte JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id) WHERE wte.id = ?`,
      (exId) => [exId],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_template_exercise', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.put('/:id/blocks/:blockId/exercises/reorder', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, blockId } = req.params as { id: string; blockId: string };
  if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of exercise-item ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'workout_template_exercises', 'workout_template_block_id', blockId, order));
    const { rows } = await db.query(
      'SELECT *, COALESCE(base_exercise_id, exercise_id) AS exercise_id FROM workout_template_exercises WHERE workout_template_block_id = ? AND gym_id = ? AND deleted_at IS NULL ORDER BY position ASC',
      [blockId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.put('/:id/blocks/:blockId/exercises/:exId', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId, exId } = req.params as { id: string; blockId: string; exId: string };
  if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
  const parsed = parseExerciseItemBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  try {
    const { rows: exRows } = await db.query('SELECT 1 FROM exercises WHERE id = ? AND gym_id = ?', [parsed.exercise_id, gymId]);
    if (exRows.length === 0) return res.status(400).json({ error: 'exercise_id does not belong to this gym' });
    const { rowCount } = await db.query(
      `UPDATE workout_template_exercises SET
        exercise_id = ?, min_reps = ?, max_reps = ?, sets = ?, rest_seconds = ?, tempo = ?,
        result_type_id = ?, target_value = ?, min_value = ?, max_value = ?, unit = ?,
        modified_at = UTC_TIMESTAMP(), modified_by_membership_id = ?
       WHERE id = ? AND workout_template_block_id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [parsed.exercise_id, parsed.min_reps, parsed.max_reps, parsed.sets, parsed.rest_seconds, parsed.tempo,
       parsed.result_type_id, parsed.target_value, parsed.min_value, parsed.max_value, parsed.unit, gymMembershipId,
       exId, blockId, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Exercise item not found' });
    const { rows } = await db.query(
      `SELECT wte.*, COALESCE(wte.base_exercise_id, wte.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_template_exercises wte JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id) WHERE wte.id = ?`,
      [exId],
    );
    recordAudit(req, { action: 'update', entityType: 'workout_template_exercise', entityId: exId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.post('/:id/blocks/:blockId/exercises/:exId/duplicate', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  const { id, blockId, exId } = req.params as { id: string; blockId: string; exId: string };
  if (!(await blockExists(blockId, id, gymId))) return res.status(404).json({ error: 'Block not found' });
  try {
    const { rows: srcRows } = await db.query(
      'SELECT * FROM workout_template_exercises WHERE id = ? AND workout_template_block_id = ? AND gym_id = ? AND deleted_at IS NULL',
      [exId, blockId, gymId],
    );
    if (srcRows.length === 0) return res.status(404).json({ error: 'Exercise item not found' });
    const src = srcRows[0];

    const { rows: blockRows } = await db.query(
      `SELECT b.type, COUNT(wte.id) AS ex_count
       FROM workout_template_blocks b
       LEFT JOIN workout_template_exercises wte ON wte.workout_template_block_id = b.id AND wte.deleted_at IS NULL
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

    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM workout_template_exercises WHERE workout_template_block_id = ? AND deleted_at IS NULL',
      [blockId],
    );
    const row = await insertAndFetch(
      `INSERT INTO workout_template_exercises
        (gym_id, workout_template_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo,
         result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
       VALUES (?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, blockId, src.exercise_id ?? null, src.base_exercise_id ?? null, posRows[0].next_position, src.min_reps, src.max_reps, src.sets, src.rest_seconds, src.tempo,
       src.result_type_id ?? null, src.target_value ?? null, src.min_value ?? null, src.max_value ?? null, src.unit ?? null, gymMembershipId],
      `SELECT wte.*, COALESCE(wte.base_exercise_id, wte.exercise_id) AS exercise_id, ${localizedExerciseNameSql('e', getRequestLocale(req))} AS exercise_name,
              ${effectiveImageUrlSql('e')} AS exercise_image_url, ${effectiveImageThumbnailUrlSql('e')} AS exercise_image_thumbnail_url, ${exerciseGenderImageColumnsSql('e')}, ${effectiveVideoUrlSql('e')} AS exercise_video_url, ${effectiveVideoPosterSql('e')} AS exercise_video_thumbnail_url
       FROM workout_template_exercises wte JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id) WHERE wte.id = ?`,
      (newId) => [newId],
    );
    recordAudit(req, { action: 'create', entityType: 'workout_template_exercise', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

workoutTemplatesRouter.delete('/:id/blocks/:blockId/exercises/:exId', requireModuleWrite('TRAINING'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { blockId, exId } = req.params as { id: string; blockId: string; exId: string };
  const { rowCount } = await db.query(
    'UPDATE workout_template_exercises SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND workout_template_block_id = ? AND gym_id = ? AND deleted_at IS NULL',
    [exId, blockId, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Exercise item not found' });
  recordAudit(req, { action: 'delete', entityType: 'workout_template_exercise', entityId: exId });
  res.status(204).send();
});
