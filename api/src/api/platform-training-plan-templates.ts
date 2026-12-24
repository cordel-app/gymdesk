import { parseWorkoutDayInput, workoutDayOrAllDays } from '../domain/workoutDay';
import { Router } from 'express';
import { db, Tx } from '../infra/db';
import { requireSuperadmin } from '../infra/tenantContext';
import { resolvePlatformActor } from '../domain/auditActor';
import { recordAudit } from '../infra/audit';
import { insertAndFetch } from '../infra/db-helpers';
import { assignableWorkoutTemplateScope } from '../domain/assignableWorkoutTemplate';
import { TEMPLATE_DAY_COUNT_SQL } from '../domain/trainingPlanTemplateDays';
import { memberNotesSetParams, parseMemberNotesInput } from '../domain/nutritionPlanMemberNotes';
import { parseListSort } from '../domain/listSort';
import { BASE_TRAINING_PLAN_TEMPLATE_SORT } from '../domain/trainingPlanTemplateSort';
import { BASE_LOCALE, SUPPORTED_LOCALES, SupportedLocale, TRANSLATABLE_LOCALES, getRequestLocale } from '../infra/locale';
import {
  parseTrainingPlanTemplateTranslations,
  trainingPlanTemplateNameSearchSql,
  trainingPlanTemplateTextColumns,
  withTrainingPlanTemplateTranslations,
  writeTrainingPlanTemplateTranslations,
} from '../domain/trainingPlanTemplateTranslations';
import { BASE_HIERARCHY_SCOPE, inPositionOrder, loadTemplateHierarchy } from './training-plan-template-hierarchy';
import { TemplateWorkoutsError, parseTemplateWorkoutsInput, saveTemplateWorkoutsTx } from './training-plan-template-workouts';

export const platformTrainingPlanTemplatesRouter = Router();

const STATUSES = ['active', 'inactive', 'draft', 'deleted'];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

async function reorder(tx: Tx, table: string, parentColumn: string, parentId: string, orderedIds: number[]) {
  await tx.query(`UPDATE ${table} SET position = position + 1000000 WHERE ${parentColumn} = ?`, [parentId]);
  for (let i = 0; i < orderedIds.length; i++) {
    await tx.query(`UPDATE ${table} SET position = ? WHERE id = ? AND ${parentColumn} = ?`, [i + 1, orderedIds[i], parentId]);
  }
}

async function templateExists(id: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM training_plan_templates WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
    [id],
  );
  return rows.length > 0;
}

/** #4011: one Base template as the list reports it, with its translations. */
async function readListRow(id: number | string, locale: SupportedLocale) {
  const { rows } = await db.query(
    `SELECT tpt.*,
            (SELECT COUNT(*) FROM training_plan_template_workouts WHERE training_plan_template_id = tpt.id) AS workout_count,
            ${TEMPLATE_DAY_COUNT_SQL} AS num_days,
            ${trainingPlanTemplateTextColumns('tpt', locale)}
       FROM training_plan_templates tpt WHERE tpt.id = ?`,
    [id],
  );
  return rows[0] ? withTrainingPlanTemplateTranslations(rows[0]) : undefined;
}

/* ── TrainingPlanTemplate ────────────────────────────────────────────────── */

/** #4011: the languages the globe editor offers. Registered before `/:id`. */
platformTrainingPlanTemplatesRouter.get('/locales', requireSuperadmin, (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

platformTrainingPlanTemplatesRouter.get('/', requireSuperadmin, async (req, res, next) => {
  const status = req.query.status as string | undefined;
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  // #3697: the clicked header's column, through the one list-sort parser.
  const sort = parseListSort(req.query, BASE_TRAINING_PLAN_TEMPLATE_SORT);
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? DEFAULT_LIMIT), 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
  try {
    const where: string[] = ["tpt.gym_id IS NULL", "tpt.status != 'deleted'"];
    const params: any[] = [];
    if (status) { where.push('tpt.status = ?'); params.push(status); }
    if (name) { where.push(trainingPlanTemplateNameSearchSql('tpt')); params.push(`%${name}%`, `%${name}%`); }
    const whereSql = where.join(' AND ');
    const { rows: countRows } = await db.query(
      `SELECT COUNT(*) AS total FROM training_plan_templates tpt WHERE ${whereSql}`,
      params,
    );
    const { rows } = await db.query(
      `SELECT tpt.*,
              (SELECT COUNT(*) FROM training_plan_template_workouts WHERE training_plan_template_id = tpt.id) AS workout_count,
              ${TEMPLATE_DAY_COUNT_SQL} AS num_days,
              ${trainingPlanTemplateTextColumns('tpt', getRequestLocale(req))}
       FROM training_plan_templates tpt
       WHERE ${whereSql}
       ORDER BY ${sort.orderBy} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    res.json({ items: rows.map(withTrainingPlanTemplateTranslations), total: Number(countRows[0].total), limit, offset });
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.get('/:id', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    const { rows } = await db.query(
      `SELECT tpt.*, ${TEMPLATE_DAY_COUNT_SQL} AS num_days, ${trainingPlanTemplateTextColumns('tpt', getRequestLocale(req))},
        (SELECT JSON_ARRAYAGG(item) FROM (
          SELECT JSON_OBJECT(
              'id', j.id, 'position', j.position, 'scheduled_weekday', j.scheduled_weekday, 'numbered_day', j.numbered_day,
              'workout_template_id', j.workout_template_id, 'workout_template_name', wt.name) AS item
          FROM training_plan_template_workouts j JOIN workout_templates wt ON wt.id = j.workout_template_id
          WHERE j.training_plan_template_id = tpt.id
          ORDER BY j.position
        ) t1) AS workouts
       FROM training_plan_templates tpt
       WHERE tpt.id = ? AND tpt.gym_id IS NULL AND tpt.status != 'deleted'`,
      [id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Training plan template not found' });
    res.json({ ...withTrainingPlanTemplateTranslations(rows[0]), workouts: inPositionOrder(rows[0].workouts) });
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.post('/', requireSuperadmin, async (req, res, next) => {
  const actor = resolvePlatformActor((req as any).superadminName);
  const { name, description, status } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const texts = parseTrainingPlanTemplateTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  try {
    const newId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        'INSERT INTO training_plan_templates (gym_id, name, description, member_notes, status, created_by, modified_at, modified_by) VALUES (NULL, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)',
        [name.trim(), description ?? null, memberNotes.kind === 'value' ? memberNotes.value : null,
          status ?? 'active', actor, actor],
      );
      await writeTrainingPlanTemplateTranslations(tx, insertId, texts);
      return insertId;
    });
    const row = await readListRow(newId, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'training_plan_template', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.put('/:id', requireSuperadmin, async (req, res, next) => {
  const actor = resolvePlatformActor((req as any).superadminName);
  const { id } = req.params as { id: string };
  const { name, description, status } = req.body;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const texts = parseTrainingPlanTemplateTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  // #4730: the editor's one Save sends the workout list with the fields; absent leaves the workouts alone.
  const workouts = parseTemplateWorkoutsInput(req.body);
  if (workouts.kind === 'error') return res.status(400).json({ error: workouts.error });
  try {
    const saved = await db.transaction(async (tx) => {
      const { rowCount: n } = await tx.query(
      `UPDATE training_plan_templates SET
        name = COALESCE(?, name), description = IF(?, ?, description), status = COALESCE(?, status),
        member_notes = IF(?, ?, member_notes),
        modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id IS NULL AND status != 'deleted'`,
      [name?.trim() ?? null, 'description' in req.body ? 1 : 0, description ?? null, status ?? null,
        ...memberNotesSetParams(memberNotes),
        actor, id],
      );
      if ((n ?? 0) === 0) return null;
      await writeTrainingPlanTemplateTranslations(tx, id, texts);
      return workouts.kind === 'value'
        ? await saveTemplateWorkoutsTx(tx, id, null, workouts.workouts)
        : { created: [], updated: [], deleted: [] };
    });
    if (!saved) return res.status(404).json({ error: 'Training plan template not found' });
    const row = await readListRow(id, getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'training_plan_template', entityId: id, next: row });
    for (const linkId of saved.created) recordAudit(req, { action: 'create', entityType: 'training_plan_template_workout', entityId: linkId });
    for (const linkId of saved.updated) recordAudit(req, { action: 'update', entityType: 'training_plan_template_workout', entityId: linkId });
    for (const linkId of saved.deleted) recordAudit(req, { action: 'delete', entityType: 'training_plan_template_workout', entityId: linkId });
    res.json(row);
  } catch (err) {
    if (err instanceof TemplateWorkoutsError) return res.status(err.status).json({ code: err.code, error: err.message });
    next(err);
  }
});

platformTrainingPlanTemplatesRouter.delete('/:id', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  const actor = resolvePlatformActor((req as any).superadminName);
  try {
    const { rowCount } = await db.query(
      "UPDATE training_plan_templates SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
      [actor, id],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Training plan template not found' });
    recordAudit(req, { action: 'delete', entityType: 'training_plan_template', entityId: id });
    res.status(204).send();
  } catch (err) { next(err); }
});

/**
 * #3933: the workout tree of a Base Training Plan Template — the gym router's
 * own read (`loadTemplateHierarchy()`), scoped to the System rows, so Cordel's
 * page renders the same `TrainingPlanTree`.
 */
platformTrainingPlanTemplatesRouter.get('/:id/hierarchy', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    const hierarchy = await loadTemplateHierarchy(id, BASE_HIERARCHY_SCOPE, getRequestLocale(req));
    if (!hierarchy) return res.status(404).json({ error: 'Training plan template not found' });
    res.json(hierarchy);
  } catch (err) { next(err); }
});

/* ── TrainingPlanTemplateWorkout (junction) ──────────────────────────────── */

platformTrainingPlanTemplatesRouter.get('/:id/workouts', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    if (!(await templateExists(id))) return res.status(404).json({ error: 'Training plan template not found' });
    const { rows } = await db.query(
      `SELECT j.*, wt.name AS workout_template_name FROM training_plan_template_workouts j
       JOIN workout_templates wt ON wt.id = j.workout_template_id
       WHERE j.training_plan_template_id = ? AND j.gym_id IS NULL ORDER BY j.position ASC`,
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.post('/:id/workouts', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await templateExists(id))) return res.status(404).json({ error: 'Training plan template not found' });
  const workoutTemplateId = Number(req.body.workout_template_id);
  if (!Number.isInteger(workoutTemplateId) || workoutTemplateId <= 0) {
    return res.status(400).json({ error: 'workout_template_id is required' });
  }
  const dayInput = parseWorkoutDayInput(req.body);
  if (dayInput.kind === 'error') return res.status(400).json({ error: dayInput.error });
  const day = workoutDayOrAllDays(dayInput);
  const assignable = assignableWorkoutTemplateScope('wt', null);
  try {
    const { rows: wtRows } = await db.query(
      `SELECT 1 FROM workout_templates wt WHERE wt.id = ? AND ${assignable.sql}`,
      [workoutTemplateId, ...assignable.params],
    );
    if (wtRows.length === 0) return res.status(400).json({ error: 'workout_template_id is not an active base workout template' });
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM training_plan_template_workouts WHERE training_plan_template_id = ?',
      [id],
    );
    const row = await insertAndFetch(
      `INSERT INTO training_plan_template_workouts (gym_id, training_plan_template_id, workout_template_id, position, scheduled_weekday, numbered_day)
       VALUES (NULL, ?, ?, ?, ?, ?)`,
      [id, workoutTemplateId, posRows[0].next_position, day.scheduled_weekday, day.numbered_day],
      `SELECT j.*, wt.name AS workout_template_name FROM training_plan_template_workouts j
       JOIN workout_templates wt ON wt.id = j.workout_template_id WHERE j.id = ?`,
      (linkId) => [linkId],
    );
    recordAudit(req, { action: 'create', entityType: 'training_plan_template_workout', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.put('/:id/workouts/reorder', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await templateExists(id))) return res.status(404).json({ error: 'Training plan template not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of junction-row ids' });
  try {
    await db.transaction(async (tx) => reorder(tx, 'training_plan_template_workouts', 'training_plan_template_id', id, order));
    const { rows } = await db.query(
      `SELECT j.*, wt.name AS workout_template_name FROM training_plan_template_workouts j
       JOIN workout_templates wt ON wt.id = j.workout_template_id
       WHERE j.training_plan_template_id = ? AND j.gym_id IS NULL ORDER BY j.position ASC`,
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.put('/:id/workouts/:linkId', requireSuperadmin, async (req, res, next) => {
  const { id, linkId } = req.params as { id: string; linkId: string };
  if (!(await templateExists(id))) return res.status(404).json({ error: 'Training plan template not found' });
  const dayInput = parseWorkoutDayInput(req.body);
  if (dayInput.kind === 'error') return res.status(400).json({ error: dayInput.error });
  const day = workoutDayOrAllDays(dayInput);
  try {
    const { rowCount } = await db.query(
      'UPDATE training_plan_template_workouts SET scheduled_weekday = ?, numbered_day = ? WHERE id = ? AND training_plan_template_id = ? AND gym_id IS NULL',
      [day.scheduled_weekday, day.numbered_day, linkId, id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Link not found' });
    const { rows } = await db.query(
      `SELECT j.*, wt.name AS workout_template_name FROM training_plan_template_workouts j
       JOIN workout_templates wt ON wt.id = j.workout_template_id WHERE j.id = ?`,
      [linkId],
    );
    recordAudit(req, { action: 'update', entityType: 'training_plan_template_workout', entityId: linkId, next: rows[0] });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

platformTrainingPlanTemplatesRouter.delete('/:id/workouts/:linkId', requireSuperadmin, async (req, res, next) => {
  const { id, linkId } = req.params as { id: string; linkId: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM training_plan_template_workouts WHERE id = ? AND training_plan_template_id = ? AND gym_id IS NULL',
      [linkId, id],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Link not found' });
    recordAudit(req, { action: 'delete', entityType: 'training_plan_template_workout', entityId: linkId });
    res.status(204).send();
  } catch (err) { next(err); }
});
