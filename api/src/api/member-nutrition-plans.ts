import { Router } from 'express';
import { parseStatusListFilter, statusListSql } from '../domain/listStatusFilter';
import { db, Tx } from '../infra/db';
import { BASE_MEAL_JOIN_SQL, baseMealColumnsSql, listBaseMealsHandler, resolveBaseMealInput } from './base-meal-reference';
import { goalOptionsHandler, validateNutritionPlanGoal } from './nutrition-plan-goal-catalogue';
import { parseGoalQuantity, parseGoalUnit } from '../domain/nutritionPlanGoalAmount';
import { goalRowsSql, parseGoalIllustrationInput, validateGoalIllustration } from './nutrition-goal-illustration';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { createNutritionPlanTx } from './nutrition-plan-creation';
import { handleDupEntry } from '../infra/db-helpers';
import { localizedNameExpr } from '../domain/nutritionLibrary';
import { BASE_LOCALE, SUPPORTED_LOCALES, TRANSLATABLE_LOCALES, getRequestLocale, SupportedLocale } from '../infra/locale';
import {
  copyMemberNutritionPlanTranslations,
  memberNutritionPlanTextColumns,
  parseMemberNutritionPlanTranslations,
  writeMemberNutritionPlanTranslations,
} from '../domain/memberNutritionPlanTranslations';
import { resolveRequestActor } from '../domain/auditActor';
import { gymToday } from '../domain/workoutProgress';
import { nutritionPlanEditMode } from '../domain/nutritionPlanVersioning';
import { MEMBER_PLAN_COMPONENT_TYPES, isComponentType } from '../domain/nutritionComponentTypes';
import { memberNotesSetParams, parseMemberNotesInput } from '../domain/nutritionPlanMemberNotes';
import { memberNutritionPlanConversionRouter } from './nutrition-plan-template-conversion';
import { parseListSort } from '../domain/listSort';
import { ASSIGNED_NUTRITION_PLAN_SORT } from '../domain/nutritionPlanSort';
import { activateDraftNutritionPlanTx, activePlansReplacedBy } from './nutrition-plan-activation';
import { sameAssignedPlanContent } from '../domain/assignedPlanContent';
import { loadNutritionPlanContent, loadNutritionPlanTexts } from './assigned-plan-content';

export const memberNutritionPlansRouter = Router();
// #3484: Convert to Template (writes the working copy; the plan itself is only read).
memberNutritionPlansRouter.use(memberNutritionPlanConversionRouter);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


// member_nutrition_plan_meal_items.component_type has a narrower CHECK than the
// template equivalent (chk_mnpmi_comp, migration 105) — no drink/dessert/other.
const COMPONENT_TYPES = MEMBER_PLAN_COMPONENT_TYPES;
const VALID_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6, 7];

// #4014 stage 2: every read reports the plan's texts in the request locale and their three maps.
const planSelect = (locale: SupportedLocale) => `
  SELECT mnp.*, ${memberNutritionPlanTextColumns('mnp', locale)}, m.name AS member_name,
         (SELECT COUNT(*) FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = mnp.id) AS day_count
  FROM member_nutrition_plans mnp
  JOIN members m ON m.id = mnp.member_id
`;

/* ── helpers ──────────────────────────────────────────────────────────────── */

/** The gym's own date (YYYY-MM-DD), the day #3405's edit mode is decided against. */
async function gymTodayFor(gymId: string): Promise<string> {
  const { rows } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  return gymToday(new Date(), rows[0]?.time_zone ?? 'Europe/Madrid');
}

/** #3405: every plan row a read answers carries how it is edited, so the Admin asks no rule of its own. */
function withEditMode<T extends { status: string; start_date: any }>(rows: T[], today: string): (T & { edit_mode: string })[] {
  return rows.map((row) => ({ ...row, edit_mode: nutritionPlanEditMode(row, today) }));
}

/**
 * Loads the plan and writes a 404/403/409 response itself when it can't be mutated; returns null in that case.
 * #3405: an Active plan effective before today is an immutable snapshot — its content is changed only
 * through `edit-draft` + `publish-version`, so a direct write answers `409 edit_as_version`.
 */
async function loadActivePlan(res: any, id: string, gymId: string) {
  const { rows } = await db.query(
    "SELECT * FROM member_nutrition_plans WHERE id = ? AND gym_id = ? AND status != 'deleted'",
    [id, gymId],
  );
  if (rows.length === 0) { res.status(404).json({ error: 'Member nutrition plan not found' }); return null; }
  const mode = nutritionPlanEditMode(rows[0], await gymTodayFor(gymId));
  if (mode === 'read_only') {
    res.status(403).json({ error: 'This nutrition plan is read-only and cannot be modified.' });
    return null;
  }
  if (mode === 'versioned') {
    res.status(409).json({
      code: 'edit_as_version',
      error: 'This nutrition plan is active and has been in effect before today: edit it as a new version.',
    });
    return null;
  }
  return rows[0];
}

async function dayExists(planId: string, dayId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM member_nutrition_plan_days WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
    [dayId, planId, gymId],
  );
  return rows.length > 0;
}

async function mealExists(dayId: string, mealId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM member_nutrition_plan_meals WHERE id = ? AND member_nutrition_plan_day_id = ? AND gym_id = ?',
    [mealId, dayId, gymId],
  );
  return rows.length > 0;
}

async function libraryItemExists(id: number): Promise<boolean> {
  const { rows } = await db.query('SELECT 1 FROM nutrition_library_item_catalogue WHERE id = ?', [id]);
  return rows.length > 0;
}

async function reorder(tx: Tx, table: string, parentColumn: string, parentId: string | number, orderedIds: number[]) {
  await tx.query(`UPDATE ${table} SET position = position + 1000000 WHERE ${parentColumn} = ?`, [parentId]);
  for (let i = 0; i < orderedIds.length; i++) {
    await tx.query(`UPDATE ${table} SET position = ? WHERE id = ? AND ${parentColumn} = ?`, [i + 1, orderedIds[i], parentId]);
  }
}

// #3328 stage 2: a meal reports its Base Meal (name, description, image) beside its own fields.
const mealSelect = (locale: SupportedLocale) => `
  SELECT m.id, m.gym_id, m.member_nutrition_plan_day_id,
         m.notes, m.position,
         ${baseMealColumnsSql(locale)}
  FROM member_nutrition_plan_meals m
  ${BASE_MEAL_JOIN_SQL}
`;

async function fetchMealWithItems(mealId: string | number, locale: SupportedLocale) {
  const { rows: mealRows } = await db.query(`${mealSelect(locale)} WHERE m.id = ?`, [mealId]);
  if (mealRows.length === 0) return null;
  const meal = mealRows[0];
  const { rows: items } = await db.query(
    `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', locale)},
            i.component_type, i.quantity, i.unit, i.position
     FROM member_nutrition_plan_meal_items i
     JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
     WHERE i.meal_id = ?
     ORDER BY i.position ASC`,
    [mealId],
  );
  return { ...meal, items };
}

/* ── Create (from scratch or from a template) ────────────────────────────────
 * #443: the "+ New Nutrition Plan" flow's backend — mirrors gym-training-plans.ts's
 * POST /training-plans. Plain creation is used for the "from scratch" choice;
 * template_id set clones the template hierarchy via createNutritionPlanTx,
 * the same helper /nutrition-plan-templates/:id/assign now shares. */

/* ── Food Type (component_type) options ──────────────────────────────────── */
// #812: the set this surface accepts, served from the same constant the write
// routes validate against — so the admin's Food Type selector cannot offer a
// value the CHECK would refuse, and does not carry a second copy of the set.
// Registered before `/:id`, or Express reads `component-types` as an id.

// #3328 stage 2: the Base Meals a meal may be (the picker's list). Before `/:id`.
memberNutritionPlansRouter.get('/base-meals', listBaseMealsHandler);

/**
 * #4014 stage 2: the languages an Assigned Nutrition Plan's texts are entered in,
 * for the Admin's globe fields. Registered before `/:id`.
 */
memberNutritionPlansRouter.get('/locales', (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

// #4671: the Nutrition Goals a goal may name — the gym's catalogue scope. Before `/:id`.
memberNutritionPlansRouter.get('/goal-options', goalOptionsHandler('gym'));

memberNutritionPlansRouter.get('/component-types', (_req, res) => {
  res.json({ component_types: COMPONENT_TYPES });
});

memberNutritionPlansRouter.post('/', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { member_id, template_id, name, description, start_date, confirm } = req.body;

  const memberId = Number(member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  const templateId = template_id == null || template_id === '' ? null : Number(template_id);
  if (templateId !== null && (!Number.isInteger(templateId) || templateId <= 0)) {
    return res.status(400).json({ error: 'template_id must be a template id' });
  }
  if (!templateId && !name?.trim()) {
    return res.status(400).json({ error: 'name is required when creating a plan from scratch (no template_id)' });
  }
  if (!start_date || typeof start_date !== 'string' || !DATE_RE.test(start_date)) {
    return res.status(400).json({ error: 'start_date is required (YYYY-MM-DD)' });
  }
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });

  try {
    const { rows: memberRows } = await db.query(
      'SELECT 1 FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [memberId, gymId],
    );
    if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

    const created = await db.transaction((tx) => createNutritionPlanTx(tx, {
      gymId, memberId, actor,
      templateId,
      name: name?.trim() || null,
      description,
      ...(memberNotes.kind === 'value' ? { memberNotes: memberNotes.value } : {}),
      startDate: start_date,
      confirmReplace: confirm === true,
    }));

    const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ?`, [created.planId]);
    recordAudit(req, {
      action: 'create', entityType: 'member_nutrition_plan', entityId: created.planId,
      next: { member_id: memberId, template_id: templateId, name: created.planName, start_date },
    });
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(err.body ?? { error: err.message });
    next(err);
  }
});

/** The statuses the list may be filtered by (#2661); `deleted` is never listed. */
const LISTABLE_PLAN_STATUSES = ['active', 'draft', 'completed'];

/* ── List ─────────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = req.query.member_id ? Number(req.query.member_id) : null;
  if (memberId !== null && !Number.isInteger(memberId)) {
    return res.status(400).json({ error: 'member_id must be an integer' });
  }
  // #2661: the list's Status filter is a closed set (a deleted plan is never
  // listed), the Member filter a free-text, partial match on the member's name.
  // #3868: one status or a combination (`active,draft`, the Admin's default).
  const statusFilter = parseStatusListFilter(req.query.status, LISTABLE_PLAN_STATUSES);
  if ('error' in statusFilter) return res.status(400).json({ error: statusFilter.error });
  const statuses = statusFilter.statuses;
  const memberName = typeof req.query.member === 'string' ? req.query.member.trim() : '';
  // #3697: the clicked header's column (newest first by default), through the one list-sort parser.
  const sort = parseListSort(req.query, ASSIGNED_NUTRITION_PLAN_SORT);
  try {
    const where: string[] = ["mnp.gym_id = ?", "mnp.status != 'deleted'"];
    const params: any[] = [gymId];
    if (memberId !== null) { where.push('mnp.member_id = ?'); params.push(memberId); }
    if (statuses !== null) { where.push(statusListSql('mnp.status', statuses)); params.push(...statuses); }
    if (memberName) {
      where.push('m.name LIKE ?');
      params.push(`%${memberName}%`);
    }

    const { rows } = await db.query(
      `${planSelect(getRequestLocale(req))} WHERE ${where.join(' AND ')} ORDER BY ${sort.orderBy}`,
      params,
    );
    res.json(withEditMode(rows, await gymTodayFor(gymId)));
  } catch (err) { next(err); }
});

/* ── Get single ───────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `${planSelect(getRequestLocale(req))} WHERE mnp.id = ? AND mnp.gym_id = ? AND mnp.status != 'deleted'`,
      [req.params.id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });
    res.json(withEditMode(rows, await gymTodayFor(gymId))[0]);
  } catch (err) { next(err); }
});

/* ── Edit ─────────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.put('/:id', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  const { name, description, start_date } = req.body;
  if ('name' in req.body && !name?.trim()) return res.status(400).json({ error: 'name cannot be empty' });
  // #3403: an assigned plan always has a start date — it can be changed, never cleared.
  if ('start_date' in req.body && !(typeof start_date === 'string' && DATE_RE.test(start_date))) {
    return res.status(400).json({ error: 'start_date must be YYYY-MM-DD and cannot be cleared' });
  }
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  // #4014 stage 2: the three texts in every language.
  const texts = parseMemberNutritionPlanTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE member_nutrition_plans SET
          name = COALESCE(?, name), description = IF(?, ?, description), member_notes = IF(?, ?, member_notes),
          start_date = IF(?, ?, start_date),
          modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ? AND gym_id = ?`,
        [
          name?.trim() ?? null,
          'description' in req.body ? 1 : 0, description ?? null,
          ...memberNotesSetParams(memberNotes),
          'start_date' in req.body ? 1 : 0, start_date ?? null,
          actor, id, gymId,
        ],
      );
      await writeMemberNutritionPlanTranslations(tx, id, texts);
    });
    const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ? AND mnp.gym_id = ?`, [id, gymId]);
    recordAudit(req, { action: 'update', entityType: 'member_nutrition_plan', entityId: id, next: rows[0] });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

/* ── Complete ─────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/complete', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const { rows: planRows } = await db.query(
      "SELECT status FROM member_nutrition_plans WHERE id = ? AND gym_id = ? AND status != 'deleted'", [id, gymId]);
    if (planRows.length === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });
    if (planRows[0].status !== 'active' && planRows[0].status !== 'draft') {
      return res.status(403).json({ error: 'This nutrition plan is read-only and cannot be modified.' });
    }
    if (planRows[0].status !== 'active') return res.status(409).json({ error: 'Only an active nutrition plan can be completed' });
    await db.query(
      "UPDATE member_nutrition_plans SET status = 'completed', end_date = CURRENT_DATE(), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?",
      [actor, id, gymId],
    );
    const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ? AND mnp.gym_id = ?`, [id, gymId]);
    recordAudit(req, { action: 'update', entityType: 'member_nutrition_plan', entityId: id, next: rows[0] });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

/** Copies days, meals, items, restrictions and goals of one plan into another (Duplicate and #1970 drafts). */
async function copyNutritionPlanContentsTx(tx: Tx, gymId: string, fromId: string | number, toId: string | number) {
  const { rows: days } = await tx.query(
    'SELECT * FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ? ORDER BY position ASC',
    [fromId],
  );
  for (const day of days) {
    const { insertId: newDayId } = await tx.query(
      'INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, ?, ?)',
      [gymId, toId, day.weekday, day.position],
    );
    const { rows: meals } = await tx.query(
      'SELECT * FROM member_nutrition_plan_meals WHERE member_nutrition_plan_day_id = ? ORDER BY position ASC',
      [day.id],
    );
    for (const meal of meals) {
      const { insertId: newMealId } = await tx.query(
        'INSERT INTO member_nutrition_plan_meals (gym_id, member_nutrition_plan_day_id, base_meal_id, notes, position) VALUES (?, ?, ?, ?, ?)',
        [gymId, newDayId, meal.base_meal_id, meal.notes ?? null, meal.position],
      );
      const { rows: items } = await tx.query(
        'SELECT * FROM member_nutrition_plan_meal_items WHERE meal_id = ? ORDER BY position ASC',
        [meal.id],
      );
      for (const item of items) {
        await tx.query(
          'INSERT INTO member_nutrition_plan_meal_items (gym_id, meal_id, nutrition_library_item_id, base_nutrition_library_item_id, component_type, quantity, unit, position) VALUES (?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?, ?, ?)',
          [gymId, newMealId, (item.base_nutrition_library_item_id ?? item.nutrition_library_item_id), (item.base_nutrition_library_item_id ?? item.nutrition_library_item_id), item.component_type, item.quantity ?? null, item.unit ?? null, item.position],
        );
      }
    }
  }

  const { rows: restrictions } = await tx.query(
    'SELECT * FROM member_nutrition_plan_restrictions WHERE member_nutrition_plan_id = ? ORDER BY position ASC',
    [fromId],
  );
  for (const r of restrictions) {
    await tx.query(
      'INSERT INTO member_nutrition_plan_restrictions (gym_id, member_nutrition_plan_id, nutrition_library_item_id, base_nutrition_library_item_id, applies_all_days, position) VALUES (?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?)',
      [gymId, toId, (r.base_nutrition_library_item_id ?? r.nutrition_library_item_id), (r.base_nutrition_library_item_id ?? r.nutrition_library_item_id), r.applies_all_days, r.position],
    );
  }

  const { rows: goals } = await tx.query(
    'SELECT * FROM member_nutrition_plan_goals WHERE member_nutrition_plan_id = ? ORDER BY position ASC',
    [fromId],
  );
  for (const g of goals) {
    await tx.query(
      'INSERT INTO member_nutrition_plan_goals (gym_id, member_nutrition_plan_id, item_name, quantity, unit, frequency, applies_all_days, position, nutrition_library_item_id, base_nutrition_library_item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?))',
      [gymId, toId, g.item_name, g.quantity, g.unit, g.frequency, g.applies_all_days, g.position, (g.base_nutrition_library_item_id ?? g.nutrition_library_item_id ?? null), (g.base_nutrition_library_item_id ?? g.nutrition_library_item_id ?? null)],
    );
  }
}

/* ── Duplicate ────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/duplicate', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const { rows: srcRows } = await db.query(
      "SELECT * FROM member_nutrition_plans WHERE id = ? AND gym_id = ? AND status != 'deleted'",
      [id, gymId],
    );
    if (srcRows.length === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });
    const src = srcRows[0];

    let copyName = `${src.name} (Copy)`;
    const { rows: existing } = await db.query(
      'SELECT name FROM member_nutrition_plans WHERE gym_id = ? AND member_id = ? AND name LIKE ? AND status != \'deleted\'',
      [gymId, src.member_id, `${src.name} (Copy%`],
    );
    if (existing.length > 0) copyName = `${src.name} (Copy ${existing.length + 1})`;

    const newId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        'INSERT INTO member_nutrition_plans (gym_id, member_id, template_id, name, description, member_notes, start_date, status, created_by, modified_at, modified_by) VALUES (?, ?, ?, ?, ?, ?, CURRENT_DATE(), ?, ?, UTC_TIMESTAMP(), ?)',
        [gymId, src.member_id, src.template_id, copyName, src.description ?? null, src.member_notes ?? null, 'active', actor, actor],
      );

      // #4014 stage 2: the copy carries every language of the plan's texts.
      await copyMemberNutritionPlanTranslations(tx, id, insertId);
      await copyNutritionPlanContentsTx(tx, gymId, id, insertId);

      return insertId;
    });

    const { rows: newRows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ?`, [newId]);
    recordAudit(req, { action: 'create', entityType: 'member_nutrition_plan', entityId: newId, next: newRows[0] });
    res.status(201).json(newRows[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A plan with this name already exists for this member.');
  }
});

/* ── Versioning (#1970) ───────────────────────────────────────────────────── */


// Edit on an active assigned plan works on a Draft copy; the original is untouched until the
// draft is published. Idempotent: an open draft of the plan is returned as is.
memberNutritionPlansRouter.post('/:id/edit-draft', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const { rows: srcRows } = await db.query(
      "SELECT * FROM member_nutrition_plans WHERE id = ? AND gym_id = ? AND status != 'deleted'", [id, gymId]);
    if (srcRows.length === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });
    const src = srcRows[0];
    if (src.status !== 'active') return res.status(409).json({ error: 'Only an active nutrition plan can be edited as a new version' });
    // #3405: a plan not yet effective before today is edited in place — no Draft copy.
    if (nutritionPlanEditMode(src, await gymTodayFor(gymId)) === 'in_place') {
      return res.status(409).json({ code: 'edit_in_place', error: 'This nutrition plan started today or later: edit it directly.' });
    }

    let created = false;
    const draftId: number = await db.transaction(async (tx) => {
      const { rows: lock } = await tx.query(
        'SELECT status FROM member_nutrition_plans WHERE id = ? AND gym_id = ? FOR UPDATE', [id, gymId]);
      if (lock[0]?.status !== 'active') throw Object.assign(new Error('Only an active nutrition plan can be edited as a new version'), { status: 409 });
      const { rows: again } = await tx.query(
        "SELECT id FROM member_nutrition_plans WHERE draft_of_plan_id = ? AND gym_id = ? AND status = 'draft'", [id, gymId]);
      if (again[0]) return again[0].id as number;
      created = true;
      const { insertId } = await tx.query(
        `INSERT INTO member_nutrition_plans (gym_id, member_id, template_id, name, description, member_notes, start_date, status, draft_of_plan_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_DATE(), 'draft', ?, ?)`,
        [gymId, src.member_id, src.template_id, src.name, src.description ?? null, src.member_notes ?? null, id, actor],
      );
      // #4014 stage 2: the version's Draft carries every language of the plan's texts.
      await copyMemberNutritionPlanTranslations(tx, id, insertId);
      await copyNutritionPlanContentsTx(tx, gymId, id, insertId);
      return insertId;
    });
    const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ?`, [draftId]);
    if (created) recordAudit(req, { action: 'create', entityType: 'member_nutrition_plan', entityId: draftId, next: { draft_of: id, member_id: src.member_id } });
    res.status(created ? 201 : 200).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// #4665: Cancel on a version Draft. A Draft whose content and texts (every language) are still its
// source plan's is hard-deleted with its whole tree and its audit rows, so an unchanged edit session
// leaves no trace; a Draft that differs is kept for the next Edit to resume (#3405). The source plan
// is only read. Answers `{ discarded }` either way, because keeping a changed Draft is not an error.
memberNutritionPlansRouter.post('/:id/discard-draft', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  try {
    const result = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        'SELECT id, status, draft_of_plan_id FROM member_nutrition_plans WHERE id = ? AND gym_id = ? FOR UPDATE', [id, gymId]);
      const draft = rows[0];
      if (!draft || draft.status === 'deleted') throw Object.assign(new Error('Member nutrition plan not found'), { status: 404 });
      if (draft.status !== 'draft' || draft.draft_of_plan_id == null) {
        throw Object.assign(new Error('Only the Draft of an edit session can be discarded'), { status: 409, code: 'not_a_version_draft' });
      }
      const sourceId = draft.draft_of_plan_id;
      const unchanged = sameAssignedPlanContent(await loadNutritionPlanContent(tx, draft.id), await loadNutritionPlanContent(tx, sourceId))
        && sameAssignedPlanContent(await loadNutritionPlanTexts(tx, draft.id), await loadNutritionPlanTexts(tx, sourceId));
      if (!unchanged) return { discarded: false };
      // Days, meals, items, restrictions, goals and translations go with it (ON DELETE CASCADE).
      await tx.query('DELETE FROM member_nutrition_plans WHERE id = ? AND gym_id = ?', [draft.id, gymId]);
      await tx.query(
        "DELETE FROM audit_logs WHERE gym_id = ? AND entity_type = 'member_nutrition_plan' AND entity_id = ?", [gymId, String(draft.id)]);
      return { discarded: true };
    });
    res.json(result);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(err.code ? { error: err.message, code: err.code } : { error: err.message });
    next(err);
  }
});

// #3474: what activating a Draft would complete — the confirmation names the member's current
// active plan from this answer, never from a list the page happens to hold.
memberNutritionPlansRouter.get('/:id/activation', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const found = await activePlansReplacedBy(db, gymId, req.params.id);
    if (!found) return res.status(404).json({ error: 'Member nutrition plan not found' });
    res.json({ status: found.draft.status, current_plan: found.current[0] ?? null, current_plans: found.current });
  } catch (err) { next(err); }
});

// #3474: activate a Draft. One transaction completes the member's current active plan and makes
// the Draft the active one (activateDraftNutritionPlanTx); #1970's publish-version is the same route.
async function activateHandler(req: any, res: any, next: any) {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { id } = req.params as { id: string };
  try {
    const today = await gymTodayFor(gymId);
    const result = await db.transaction((tx) => activateDraftNutritionPlanTx(tx, { gymId, draftId: id, actor, today }));
    if (result.updatedInPlaceId != null) {
      // #3870: only metadata changed — the source plan was updated and the Draft discarded.
      const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ?`, [result.updatedInPlaceId]);
      recordAudit(req, { action: 'update', entityType: 'member_nutrition_plan', entityId: result.updatedInPlaceId, next: rows[0] });
      recordAudit(req, { action: 'delete', entityType: 'member_nutrition_plan', entityId: id, next: { reason: 'metadata_only_edit', updated_plan_id: result.updatedInPlaceId } });
      return res.json({ ...withEditMode(rows, today)[0], updated_in_place: true, previous_plan_id: null, previous_plan_name: null });
    }
    const { rows } = await db.query(`${planSelect(getRequestLocale(req))} WHERE mnp.id = ?`, [id]);
    const previous = result.previousPlans[0] ?? null;
    recordAudit(req, { action: 'status_change', entityType: 'member_nutrition_plan', entityId: id,
      previous: { status: 'draft' }, next: { status: 'active', replaces: previous?.id ?? null, start_date: result.startDate } });
    for (const p of result.previousPlans) {
      recordAudit(req, { action: 'status_change', entityType: 'member_nutrition_plan', entityId: p.id,
        previous: { status: 'active' }, next: { status: 'completed', replaced_by: Number(id) } });
    }
    res.json({ ...withEditMode(rows, today)[0], previous_plan_id: previous?.id ?? null, previous_plan_name: previous?.name ?? null });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(err.body ?? { error: err.message });
    next(err);
  }
}

memberNutritionPlansRouter.post('/:id/activate', requireModuleWrite('NUTRITION'), activateHandler);
memberNutritionPlansRouter.post('/:id/publish-version', requireModuleWrite('NUTRITION'), activateHandler);

/* ── Full hierarchy ───────────────────────────────────────────────────────── */

memberNutritionPlansRouter.get('/:id/hierarchy', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  try {
    const { rows: planRows } = await db.query(
      "SELECT id, name, status FROM member_nutrition_plans WHERE id = ? AND gym_id = ? AND status != 'deleted'",
      [id, gymId],
    );
    if (planRows.length === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });

    const { rows: dayRows } = await db.query(
      'SELECT * FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ? AND gym_id = ? ORDER BY position ASC',
      [id, gymId],
    );
    const days = await Promise.all(dayRows.map(async (day: any) => {
      const { rows: mealRows } = await db.query(
        `${mealSelect(getRequestLocale(req))} WHERE m.member_nutrition_plan_day_id = ? AND m.gym_id = ? ORDER BY m.position ASC`,
        [day.id, gymId],
      );
      const meals = await Promise.all(mealRows.map(async (meal: any) => {
        const { rows: items } = await db.query(
          `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                  i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
           FROM member_nutrition_plan_meal_items i
           JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
           WHERE i.meal_id = ?
           ORDER BY i.position ASC`,
          [meal.id],
        );
        return { ...meal, items };
      }));
      return { ...day, meals };
    }));

    const { rows: restrictionRows } = await db.query(
      `SELECT r.*, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))}, (SELECT GROUP_CONCAT(nlc.slug ORDER BY nlc.id SEPARATOR ', ') FROM nutrition_library_item_category_catalogue nlic JOIN nutrition_library_categories nlc ON nlc.id = nlic.category_id WHERE nlic.item_id = nli.id) AS item_category, nli.image_url AS item_image_url
       FROM member_nutrition_plan_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.member_nutrition_plan_id = ? AND r.gym_id = ?
       ORDER BY r.position ASC`,
      [id, gymId],
    );
    const { rows: goalRows } = await db.query(
      goalRowsSql('member_nutrition_plan_goals', 'g.member_nutrition_plan_id = ? AND g.gym_id = ?', getRequestLocale(req)),
      [id, gymId],
    );

    res.json({ ...planRows[0], days, restrictions: restrictionRows, goals: goalRows });
  } catch (err) { next(err); }
});

/* ── Soft delete ──────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.delete('/:id', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rowCount } = await db.query(
      "UPDATE member_nutrition_plans SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ? AND status != 'deleted'",
      [actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Member nutrition plan not found' });
    recordAudit(req, { action: 'delete', entityType: 'member_nutrition_plan', entityId: req.params.id });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Days ─────────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/days', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  const weekday = Number(req.body.weekday);
  if (!VALID_WEEKDAYS.includes(weekday)) {
    return res.status(400).json({ error: 'weekday must be 0–6 (Mon–Sun) or 7 (All Days)' });
  }
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday, position) VALUES (?, ?, ?, ?)',
      [gymId, id, weekday, posRows[0].next_position],
    );
    const { rows } = await db.query('SELECT * FROM member_nutrition_plan_days WHERE id = ?', [insertId]);
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ error: 'This weekday has already been added to the plan.' });
    }
    next(err);
  }
});

memberNutritionPlansRouter.put('/:id/days/reorder', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of day ids' });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    await db.transaction(async (tx) => reorder(tx, 'member_nutrition_plan_days', 'member_nutrition_plan_id', id, order));
    const { rows } = await db.query(
      'SELECT * FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ? AND gym_id = ? ORDER BY position ASC',
      [id, gymId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.put('/:id/days/:dayId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId } = req.params as { id: string; dayId: string };
  const weekday = Number(req.body.weekday);
  if (!VALID_WEEKDAYS.includes(weekday)) {
    return res.status(400).json({ error: 'weekday must be 0–6 (Mon–Sun) or 7 (All Days)' });
  }
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    await db.query(
      'UPDATE member_nutrition_plan_days SET weekday = ? WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [weekday, dayId, id, gymId],
    );
    const { rows } = await db.query(
      'SELECT * FROM member_nutrition_plan_days WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [dayId, id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Day not found' });
    res.json(rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ error: 'This weekday has already been added to the plan.' });
    }
    next(err);
  }
});

memberNutritionPlansRouter.delete('/:id/days/:dayId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId } = req.params as { id: string; dayId: string };
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const { rowCount } = await db.query(
      'DELETE FROM member_nutrition_plan_days WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [dayId, id, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Day not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Meals ────────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/days/:dayId/meals', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId } = req.params as { id: string; dayId: string };
  const { notes } = req.body;
  // #3841: the meal is its Base Meal (`base_meal_id`); no name or slug is stored beside it.
  const baseMeal = await resolveBaseMealInput(req.body);
  if (baseMeal.kind === 'error') return res.status(400).json({ error: baseMeal.message });
  if (baseMeal.kind === 'absent') return res.status(400).json({ error: 'base_meal_id is required' });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await dayExists(id, dayId, gymId))) return res.status(404).json({ error: 'Day not found' });
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM member_nutrition_plan_meals WHERE member_nutrition_plan_day_id = ?',
      [dayId],
    );
    const { insertId } = await db.query(
      'INSERT INTO member_nutrition_plan_meals (gym_id, member_nutrition_plan_day_id, base_meal_id, notes, position) VALUES (?, ?, ?, ?, ?)',
      [gymId, dayId, baseMeal.id, notes ?? null, posRows[0].next_position],
    );
    const meal = await fetchMealWithItems(insertId, getRequestLocale(req));
    res.status(201).json(meal);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.put('/:id/days/:dayId/meals/reorder', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId } = req.params as { id: string; dayId: string };
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: 'order must be a non-empty array of meal ids' });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await dayExists(id, dayId, gymId))) return res.status(404).json({ error: 'Day not found' });
    await db.transaction(async (tx) => reorder(tx, 'member_nutrition_plan_meals', 'member_nutrition_plan_day_id', dayId, order));
    const { rows: mealRows } = await db.query(
      `${mealSelect(getRequestLocale(req))} WHERE m.member_nutrition_plan_day_id = ? AND m.gym_id = ? ORDER BY m.position ASC`,
      [dayId, gymId],
    );
    const meals = await Promise.all(mealRows.map(async (meal: any) => {
      const { rows: items } = await db.query(
        `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                i.component_type, i.quantity, i.unit, i.position
         FROM member_nutrition_plan_meal_items i
         JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
         WHERE i.meal_id = ?
         ORDER BY i.position ASC`,
        [meal.id],
      );
      return { ...meal, items };
    }));
    res.json(meals);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.put('/:id/days/:dayId/meals/:mealId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId } = req.params as { id: string; dayId: string; mealId: string };
  const updates: string[] = [];
  const params: any[] = [];

  const { notes } = req.body;
  const baseMeal = await resolveBaseMealInput(req.body, db, { table: 'member_nutrition_plan_meals', mealId });
  if (baseMeal.kind === 'error') return res.status(400).json({ error: baseMeal.message });
  if (baseMeal.kind === 'ok') {
    updates.push('base_meal_id = ?'); params.push(baseMeal.id);
  }
  if ('notes' in req.body) {
    updates.push('notes = ?'); params.push(notes ?? null);
  }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await mealExists(dayId, mealId, gymId))) return res.status(404).json({ error: 'Meal not found' });
    params.push(mealId, dayId, gymId);
    await db.query(
      `UPDATE member_nutrition_plan_meals SET ${updates.join(', ')} WHERE id = ? AND member_nutrition_plan_day_id = ? AND gym_id = ?`,
      params,
    );
    const meal = await fetchMealWithItems(mealId, getRequestLocale(req));
    res.json(meal);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.delete('/:id/days/:dayId/meals/:mealId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId } = req.params as { id: string; dayId: string; mealId: string };
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const { rowCount } = await db.query(
      'DELETE FROM member_nutrition_plan_meals WHERE id = ? AND member_nutrition_plan_day_id = ? AND gym_id = ?',
      [mealId, dayId, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Meal not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Meal Items ───────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/days/:dayId/meals/:mealId/items', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId } = req.params as { id: string; dayId: string; mealId: string };
  const { nutrition_library_item_id, component_type, quantity, unit } = req.body;
  if (!nutrition_library_item_id) return res.status(400).json({ error: 'nutrition_library_item_id is required' });
  if (!isComponentType(COMPONENT_TYPES, component_type)) {
    return res.status(400).json({ error: `component_type must be one of: ${COMPONENT_TYPES.join(', ')}` });
  }
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await mealExists(dayId, mealId, gymId))) return res.status(404).json({ error: 'Meal not found' });
    if (!(await libraryItemExists(Number(nutrition_library_item_id)))) {
      return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
    }
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM member_nutrition_plan_meal_items WHERE meal_id = ?',
      [mealId],
    );
    const { insertId } = await db.query(
      'INSERT INTO member_nutrition_plan_meal_items (gym_id, meal_id, nutrition_library_item_id, base_nutrition_library_item_id, component_type, quantity, unit, position) VALUES (?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?, ?, ?)',
      [gymId, mealId, Number(nutrition_library_item_id), Number(nutrition_library_item_id), component_type, quantity != null ? Number(quantity) : null, unit ?? null, posRows[0].next_position],
    );
    const { rows } = await db.query(
      `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              i.component_type, i.quantity, i.unit, i.position
       FROM member_nutrition_plan_meal_items i
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
       WHERE i.id = ?`,
      [insertId],
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.put('/:id/days/:dayId/meals/:mealId/items/reorder', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId } = req.params as { id: string; dayId: string; mealId: string };
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0 || !order.every((v: unknown) => Number.isInteger(v))) {
    return res.status(400).json({ error: 'order must be a non-empty array of item ids' });
  }
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await mealExists(dayId, mealId, gymId))) return res.status(404).json({ error: 'Meal not found' });
    const { rows: current } = await db.query('SELECT id FROM member_nutrition_plan_meal_items WHERE meal_id = ? AND gym_id = ?', [mealId, gymId]);
    const currentIds = current.map((r: any) => Number(r.id)).sort((a: number, b: number) => a - b);
    const requested = [...order].sort((a: number, b: number) => a - b);
    if (currentIds.length !== requested.length || currentIds.some((v: number, i: number) => v !== requested[i])) {
      return res.status(400).json({ error: 'order must list every item of the meal exactly once' });
    }
    await db.transaction(async (tx) => reorder(tx, 'member_nutrition_plan_meal_items', 'meal_id', mealId, order));
    const { rows } = await db.query(
      `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              i.component_type, i.quantity, i.unit, i.position
       FROM member_nutrition_plan_meal_items i
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
       WHERE i.meal_id = ?
       ORDER BY i.position ASC`,
      [mealId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.put('/:id/days/:dayId/meals/:mealId/items/:itemId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId, itemId } = req.params as { id: string; dayId: string; mealId: string; itemId: string };
  const updates: string[] = [];
  const params: any[] = [];
  const { nutrition_library_item_id, component_type, quantity, unit } = req.body;

  if (nutrition_library_item_id !== undefined) {
    if (!(await libraryItemExists(Number(nutrition_library_item_id)))) {
      return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
    }
    updates.push('nutrition_library_item_id = (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL)'); params.push(Number(nutrition_library_item_id));
    updates.push('base_nutrition_library_item_id = (SELECT id FROM base_nutrition_library_items WHERE id = ?)'); params.push(Number(nutrition_library_item_id));
  }
  if (component_type !== undefined) {
    if (!isComponentType(COMPONENT_TYPES, component_type)) {
      return res.status(400).json({ error: `component_type must be one of: ${COMPONENT_TYPES.join(', ')}` });
    }
    updates.push('component_type = ?'); params.push(component_type);
  }
  if ('quantity' in req.body) {
    updates.push('quantity = ?'); params.push(quantity != null ? Number(quantity) : null);
  }
  if ('unit' in req.body) {
    updates.push('unit = ?'); params.push(unit ?? null);
  }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await mealExists(dayId, mealId, gymId))) return res.status(404).json({ error: 'Meal not found' });
    params.push(itemId, mealId);
    const { rowCount } = await db.query(
      `UPDATE member_nutrition_plan_meal_items SET ${updates.join(', ')} WHERE id = ? AND meal_id = ?`,
      params,
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Meal item not found' });
    const { rows } = await db.query(
      `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              i.component_type, i.quantity, i.unit, i.position
       FROM member_nutrition_plan_meal_items i
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
       WHERE i.id = ?`,
      [itemId],
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.delete('/:id/days/:dayId/meals/:mealId/items/:itemId', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, dayId, mealId, itemId } = req.params as { id: string; dayId: string; mealId: string; itemId: string };
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await mealExists(dayId, mealId, gymId))) return res.status(404).json({ error: 'Meal not found' });
    const { rowCount } = await db.query(
      'DELETE FROM member_nutrition_plan_meal_items WHERE id = ? AND meal_id = ?',
      [itemId, mealId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Meal item not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Restrictions ─────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/restrictions', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  const { nutrition_library_item_id, applies_all_days } = req.body;
  if (!nutrition_library_item_id) return res.status(400).json({ error: 'nutrition_library_item_id is required' });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    if (!(await libraryItemExists(Number(nutrition_library_item_id)))) {
      return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
    }
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM member_nutrition_plan_restrictions WHERE member_nutrition_plan_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO member_nutrition_plan_restrictions (gym_id, member_nutrition_plan_id, nutrition_library_item_id, base_nutrition_library_item_id, applies_all_days, position) VALUES (?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?)',
      [gymId, id, Number(nutrition_library_item_id), Number(nutrition_library_item_id), applies_all_days != null ? Number(applies_all_days) : 1, posRows[0].next_position],
    );
    const { rows } = await db.query(
      `SELECT r.*, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))}, (SELECT GROUP_CONCAT(nlc.slug ORDER BY nlc.id SEPARATOR ', ') FROM nutrition_library_item_category_catalogue nlic JOIN nutrition_library_categories nlc ON nlc.id = nlic.category_id WHERE nlic.item_id = nli.id) AS item_category
       FROM member_nutrition_plan_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.id = ?`,
      [insertId],
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.delete('/:id/restrictions/:rid', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, rid } = req.params as { id: string; rid: string };
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const { rowCount } = await db.query(
      'DELETE FROM member_nutrition_plan_restrictions WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [rid, id, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Restriction not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Goals ────────────────────────────────────────────────────────────────── */

memberNutritionPlansRouter.post('/:id/goals', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  const { item_name, quantity, unit, frequency, applies_all_days, nutrition_library_item_id } = req.body;
  // #4698: both optional, independently.
  const goalQuantity = parseGoalQuantity(quantity);
  if ('error' in goalQuantity) return res.status(400).json({ error: goalQuantity.error });
  const goalUnit = parseGoalUnit(unit);
  if ('error' in goalUnit) return res.status(400).json({ error: goalUnit.error });
  // #932: the food that illustrates the goal, optional.
  const illustration = parseGoalIllustrationInput(nutrition_library_item_id);
  if ('error' in illustration) return res.status(400).json({ error: illustration.error });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    // #4671: a goal of the gym's Nutrition Goals catalogue (System or its own).
    const goalErr = await validateNutritionPlanGoal(gymId, item_name);
    if (goalErr) return res.status(400).json({ error: goalErr });
    const illustrationErr = await validateGoalIllustration(gymId, illustration.id);
    if (illustrationErr) return res.status(400).json({ error: illustrationErr });
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM member_nutrition_plan_goals WHERE member_nutrition_plan_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO member_nutrition_plan_goals (gym_id, member_nutrition_plan_id, item_name, quantity, unit, frequency, applies_all_days, position, nutrition_library_item_id, base_nutrition_library_item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?))',
      [gymId, id, item_name, goalQuantity.value, goalUnit.value, frequency?.trim() ?? 'daily', applies_all_days != null ? Number(applies_all_days) : 1, posRows[0].next_position, illustration.id, illustration.id],
    );
    const { rows } = await db.query(goalRowsSql('member_nutrition_plan_goals', 'g.id = ?', getRequestLocale(req)), [insertId]);
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// A goal's illustration can be set or cleared after it was created: `null`
// clears it, an id must be a food the gym may use (#932). Only that field is
// editable here; a goal's quantity or frequency is still changed by replacing it.
memberNutritionPlansRouter.put('/:id/goals/:gid', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, gid } = req.params as { id: string; gid: string };
  const { nutrition_library_item_id } = req.body ?? {};
  if (nutrition_library_item_id === undefined) {
    return res.status(400).json({ error: 'nutrition_library_item_id is required (an id, or null to clear)' });
  }
  const illustration = parseGoalIllustrationInput(nutrition_library_item_id);
  if ('error' in illustration) return res.status(400).json({ error: illustration.error });
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const illustrationErr = await validateGoalIllustration(gymId, illustration.id);
    if (illustrationErr) return res.status(400).json({ error: illustrationErr });
    const { rows: found } = await db.query(
      'SELECT id FROM member_nutrition_plan_goals WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [gid, id, gymId],
    );
    if (found.length === 0) return res.status(404).json({ error: 'Goal not found' });
    await db.query(
      'UPDATE member_nutrition_plan_goals SET nutrition_library_item_id = (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), base_nutrition_library_item_id = (SELECT id FROM base_nutrition_library_items WHERE id = ?) WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [illustration.id, illustration.id, gid, id, gymId],
    );
    const { rows } = await db.query(goalRowsSql('member_nutrition_plan_goals', 'g.id = ?', getRequestLocale(req)), [gid]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});

memberNutritionPlansRouter.delete('/:id/goals/:gid', requireModuleWrite('NUTRITION'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id, gid } = req.params as { id: string; gid: string };
  try {
    const plan = await loadActivePlan(res, id, gymId);
    if (!plan) return;
    const { rowCount } = await db.query(
      'DELETE FROM member_nutrition_plan_goals WHERE id = ? AND member_nutrition_plan_id = ? AND gym_id = ?',
      [gid, id, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Goal not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});
