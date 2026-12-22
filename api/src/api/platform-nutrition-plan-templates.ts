import { Router } from 'express';
import { memberNotesSetParams, parseMemberNotesInput } from '../domain/nutritionPlanMemberNotes';
import { parseNumDaysInput } from '../domain/nutritionPlanTemplateDays';
import { db, Tx } from '../infra/db';
import { BASE_MEAL_JOIN_SQL, baseMealColumnsSql, listBaseMealsHandler, resolveBaseMealInput } from './base-meal-reference';
import { goalOptionsHandler, validateNutritionPlanGoal } from './nutrition-plan-goal-catalogue';
import { parseGoalQuantity, parseGoalUnit } from '../domain/nutritionPlanGoalAmount';
import { goalRowsSql, parseGoalIllustrationInput, validateGoalIllustration } from './nutrition-goal-illustration';
import { requireSuperadmin } from '../infra/tenantContext';
import { resolvePlatformActor } from '../domain/auditActor';
import { recordAudit } from '../infra/audit';
import { localizedNameExpr } from '../domain/nutritionLibrary';
import { BASE_LOCALE, SUPPORTED_LOCALES, TRANSLATABLE_LOCALES, getRequestLocale, SupportedLocale } from '../infra/locale';
import {
  nutritionPlanTemplateNameSearchSql,
  nutritionPlanTemplateTextColumns,
  parseNutritionPlanTemplateTranslations,
  withNutritionPlanTemplateTranslations,
  writeNutritionPlanTemplateTranslations,
} from '../domain/nutritionPlanTemplateTranslations';
import { parseListSort } from '../domain/listSort';
import { BASE_NUTRITION_PLAN_TEMPLATE_SORT } from '../domain/nutritionPlanSort';
import { TEMPLATE_COMPONENT_TYPES, isComponentType } from '../domain/nutritionComponentTypes';

export const platformNutritionPlanTemplatesRouter = Router();

const STATUSES = ['active', 'inactive', 'draft', 'deleted'];
const VALID_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6, 7];
const COMPONENT_TYPES = TEMPLATE_COMPONENT_TYPES;

/* ── helpers ─────────────────────────────────────────────────────────────── */

async function baseTemplateExists(id: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM nutrition_plan_templates WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
    [id],
  );
  return rows.length > 0;
}

async function baseDayExists(templateId: string, dayId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM nutrition_plan_template_days WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
    [dayId, templateId],
  );
  return rows.length > 0;
}

async function baseMealExists(dayId: string, mealId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM nutrition_plan_template_meals WHERE id = ? AND nutrition_plan_template_day_id = ? AND gym_id IS NULL',
    [mealId, dayId],
  );
  return rows.length > 0;
}

async function libraryItemExists(id: number): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM nutrition_library_item_catalogue WHERE id = ? AND status != 'deleted'",
    [id],
  );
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
  SELECT m.id, m.gym_id, m.nutrition_plan_template_day_id,
         m.notes, m.position,
         ${baseMealColumnsSql(locale)}
  FROM nutrition_plan_template_meals m
  ${BASE_MEAL_JOIN_SQL}
`;

async function fetchMealWithItems(mealId: string | number, locale: SupportedLocale) {
  const { rows: mealRows } = await db.query(`${mealSelect(locale)} WHERE m.id = ?`, [mealId]);
  if (mealRows.length === 0) return null;
  const meal = mealRows[0];
  const { rows: items } = await db.query(
    `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', locale)},
            i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
     FROM nutrition_plan_template_meal_items i
     JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
     WHERE i.meal_id = ?
     ORDER BY i.position ASC`,
    [mealId],
  );
  return { ...meal, items };
}

/* ── Templates ───────────────────────────────────────────────────────────── */

/* ── Food Type (component_type) options ──────────────────────────────────── */
// #812: the set this surface accepts, served from the same constant the write
// routes validate against — so the admin's Food Type selector cannot offer a
// value the CHECK would refuse, and does not carry a second copy of the set.
// Registered before `/:id`, or Express reads `component-types` as an id.

// #3328 stage 2: the Base Meals a meal may be (the picker's list). Before `/:id`.
platformNutritionPlanTemplatesRouter.get('/base-meals', requireSuperadmin, listBaseMealsHandler);

// #4671: the Nutrition Goals a Base template's goal may name — the System catalogue. Before `/:id`.
platformNutritionPlanTemplatesRouter.get('/goal-options', requireSuperadmin, goalOptionsHandler('base'));

platformNutritionPlanTemplatesRouter.get('/component-types', requireSuperadmin, (_req, res) => {
  res.json({ component_types: COMPONENT_TYPES });
});

// #4014: the languages the globe editor offers (the gym router's own contract). Before `/:id`.
platformNutritionPlanTemplatesRouter.get('/locales', requireSuperadmin, (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

/** #4014: a Base template as every write answers it, with its localized texts and translation maps. */
async function readBaseTemplateRow(id: number | string, locale: SupportedLocale) {
  const { rows } = await db.query(
    `SELECT npt.*, ${nutritionPlanTemplateTextColumns('npt', locale)}
       FROM nutrition_plan_templates npt WHERE npt.id = ?`,
    [id],
  );
  return rows[0] ? withNutritionPlanTemplateTranslations(rows[0]) : undefined;
}

platformNutritionPlanTemplatesRouter.get('/', requireSuperadmin, async (req, res, next) => {
  // #3697: the clicked header's column, through the one list-sort parser.
  const sort = parseListSort(req.query, BASE_NUTRITION_PLAN_TEMPLATE_SORT);
  const status = req.query.status as string | undefined;
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  try {
    const where: string[] = ['npt.gym_id IS NULL'];
    const params: any[] = [];
    if (status) { where.push('npt.status = ?'); params.push(status); }
    else        { where.push("npt.status != 'deleted'"); }
    // #3333 stage 2: the Base list's search box, matched on the name as the gym list's is.
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (name) { where.push(nutritionPlanTemplateNameSearchSql('npt')); params.push(`%${name}%`, `%${name}%`); }

    const { rows } = await db.query(
      `SELECT npt.id, npt.gym_id, npt.name, npt.description, npt.member_notes, npt.num_days, npt.status, npt.created_at, npt.created_by, npt.modified_at, npt.modified_by,
              (SELECT COUNT(*) FROM nutrition_plan_template_days WHERE nutrition_plan_template_id = npt.id) AS day_count,
              ${nutritionPlanTemplateTextColumns('npt', getRequestLocale(req))}
       FROM nutrition_plan_templates npt
       WHERE ${where.join(' AND ')}
       ORDER BY ${sort.orderBy}`,
      params,
    );
    res.json(rows.map(withNutritionPlanTemplateTranslations));
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.get('/:id', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    const { rows } = await db.query(
      `SELECT npt.*, ${nutritionPlanTemplateTextColumns('npt', getRequestLocale(req))}
         FROM nutrition_plan_templates npt WHERE npt.id = ? AND npt.gym_id IS NULL AND npt.status != 'deleted'`,
      [id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Template not found' });
    res.json(withNutritionPlanTemplateTranslations(rows[0]));
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.get('/:id/hierarchy', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    const { rows: tplRows } = await db.query(
      "SELECT id, name, status FROM nutrition_plan_templates WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
      [id],
    );
    if (tplRows.length === 0) return res.status(404).json({ error: 'Template not found' });

    const { rows: dayRows } = await db.query(
      'SELECT * FROM nutrition_plan_template_days WHERE nutrition_plan_template_id = ? AND gym_id IS NULL ORDER BY position ASC',
      [id],
    );
    const days = await Promise.all(dayRows.map(async (day: any) => {
      const { rows: mealRows } = await db.query(
        `${mealSelect(getRequestLocale(req))} WHERE m.nutrition_plan_template_day_id = ? AND m.gym_id IS NULL ORDER BY m.position ASC`,
        [day.id],
      );
      const meals = await Promise.all(mealRows.map(async (meal: any) => {
        const { rows: items } = await db.query(
          `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                  i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
           FROM nutrition_plan_template_meal_items i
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
       FROM nutrition_plan_template_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.nutrition_plan_template_id = ? AND r.gym_id IS NULL
       ORDER BY r.position ASC`,
      [id],
    );
    const { rows: goalRows } = await db.query(
      goalRowsSql('nutrition_plan_template_goals', 'g.nutrition_plan_template_id = ? AND g.gym_id IS NULL', getRequestLocale(req)),
      [id],
    );

    res.json({ ...tplRows[0], days, restrictions: restrictionRows, goals: goalRows });
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.post('/', requireSuperadmin, async (req, res, next) => {
  const { name, description, status } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  const numDays = parseNumDaysInput(req.body);
  if (numDays.kind === 'error') return res.status(400).json({ error: numDays.error });
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  const texts = parseNutritionPlanTemplateTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  try {
    const { rows: existing } = await db.query(
      "SELECT id FROM nutrition_plan_templates WHERE gym_id IS NULL AND name = ? AND status != 'deleted'",
      [name.trim()],
    );
    if (existing.length > 0) return res.status(409).json({ error: 'A base template with this name already exists' });

    const actor = resolvePlatformActor((req as any).superadminName);
    const insertId = await db.transaction(async (tx) => {
      const { insertId: newId } = await tx.query(
        'INSERT INTO nutrition_plan_templates (gym_id, name, description, member_notes, num_days, status, created_by, modified_at, modified_by) VALUES (NULL, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)',
        [name.trim(), description ?? null, memberNotes.kind === 'value' ? memberNotes.value : null, numDays.kind === 'value' ? numDays.value : 0, status ?? 'draft', actor, actor],
      );
      await writeNutritionPlanTemplateTranslations(tx, newId, texts);
      return newId;
    });
    const row = await readBaseTemplateRow(insertId, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'nutrition_plan_template', entityId: insertId, next: row });
    res.status(201).json(row);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.put('/:id', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  const { name, description, status } = req.body;
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  const numDays = parseNumDaysInput(req.body);
  if (numDays.kind === 'error') return res.status(400).json({ error: numDays.error });
  const memberNotes = parseMemberNotesInput(req.body);
  if (memberNotes.kind === 'error') return res.status(400).json({ error: memberNotes.error });
  const texts = parseNutritionPlanTemplateTranslations(req.body);
  if (texts.error) return res.status(400).json({ error: texts.error });
  try {
    const { rows: existing } = await db.query(
      "SELECT id, name FROM nutrition_plan_templates WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
      [id],
    );
    if (existing.length === 0) return res.status(404).json({ error: 'Template not found' });

    if (name?.trim() && name.trim() !== existing[0].name) {
      const { rows: conflict } = await db.query(
        "SELECT id FROM nutrition_plan_templates WHERE gym_id IS NULL AND name = ? AND id != ? AND status != 'deleted'",
        [name.trim(), id],
      );
      if (conflict.length > 0) return res.status(409).json({ error: 'A base template with this name already exists' });
    }

    await db.transaction(async (tx) => {
      await tx.query(
      `UPDATE nutrition_plan_templates SET
         name = COALESCE(?, name),
         description = IF(? IS NOT NULL, ?, description),
         member_notes = IF(?, ?, member_notes),
         status = COALESCE(?, status),
         num_days = IF(?, ?, num_days),
         modified_at = UTC_TIMESTAMP(),
         modified_by = ?
       WHERE id = ?`,
      [name?.trim() ?? null, description !== undefined ? description : null, description ?? null, ...memberNotesSetParams(memberNotes), status ?? null,
       numDays.kind === 'value' ? 1 : 0, numDays.kind === 'value' ? numDays.value : 0,
       resolvePlatformActor((req as any).superadminName), id],
      );
      await writeNutritionPlanTemplateTranslations(tx, id, texts);
    });
    const row = await readBaseTemplateRow(id, getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'nutrition_plan_template', entityId: id, next: row });
    res.json(row);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.delete('/:id', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    const { rowCount } = await db.query(
      "UPDATE nutrition_plan_templates SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id IS NULL AND status != 'deleted'",
      [resolvePlatformActor((req as any).superadminName), id],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Template not found' });
    recordAudit(req, { action: 'delete', entityType: 'nutrition_plan_template', entityId: id });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Days ────────────────────────────────────────────────────────────────── */

platformNutritionPlanTemplatesRouter.get('/:id/days', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
    const { rows } = await db.query(
      'SELECT * FROM nutrition_plan_template_days WHERE nutrition_plan_template_id = ? AND gym_id IS NULL ORDER BY position ASC',
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.post('/:id/days', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
  const weekday = Number(req.body.weekday);
  if (!VALID_WEEKDAYS.includes(weekday)) {
    return res.status(400).json({ error: 'weekday must be 0–6 (Mon–Sun) or 7 (All Days)' });
  }
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM nutrition_plan_template_days WHERE nutrition_plan_template_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO nutrition_plan_template_days (gym_id, nutrition_plan_template_id, weekday, position) VALUES (NULL, ?, ?, ?)',
      [id, weekday, posRows[0].next_position],
    );
    const { rows } = await db.query('SELECT * FROM nutrition_plan_template_days WHERE id = ?', [insertId]);
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ error: 'This weekday has already been added to the template.' });
    }
    next(err);
  }
});

platformNutritionPlanTemplatesRouter.put('/:id/days/reorder', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) {
    return res.status(400).json({ error: 'order must be a non-empty array of day ids' });
  }
  try {
    await db.transaction(async (tx) => reorder(tx, 'nutrition_plan_template_days', 'nutrition_plan_template_id', id, order));
    const { rows } = await db.query(
      'SELECT * FROM nutrition_plan_template_days WHERE nutrition_plan_template_id = ? AND gym_id IS NULL ORDER BY position ASC',
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.put('/:id/days/:dayId', requireSuperadmin, async (req, res, next) => {
  const { id, dayId } = req.params as { id: string; dayId: string };
  if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
  const weekday = Number(req.body.weekday);
  if (!VALID_WEEKDAYS.includes(weekday)) {
    return res.status(400).json({ error: 'weekday must be 0–6 (Mon–Sun) or 7 (All Days)' });
  }
  try {
    await db.query(
      'UPDATE nutrition_plan_template_days SET weekday = ? WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [weekday, dayId, id],
    );
    const { rows } = await db.query(
      'SELECT * FROM nutrition_plan_template_days WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [dayId, id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Day not found' });
    res.json(rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ error: 'This weekday has already been added to the template.' });
    }
    next(err);
  }
});

platformNutritionPlanTemplatesRouter.delete('/:id/days/:dayId', requireSuperadmin, async (req, res, next) => {
  const { id, dayId } = req.params as { id: string; dayId: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM nutrition_plan_template_days WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [dayId, id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Day not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Meals ───────────────────────────────────────────────────────────────── */

platformNutritionPlanTemplatesRouter.get('/:id/days/:dayId/meals', requireSuperadmin, async (req, res, next) => {
  const { id, dayId } = req.params as { id: string; dayId: string };
  try {
    if (!(await baseDayExists(id, dayId))) return res.status(404).json({ error: 'Day not found' });
    const { rows: mealRows } = await db.query(
      `${mealSelect(getRequestLocale(req))} WHERE m.nutrition_plan_template_day_id = ? AND m.gym_id IS NULL ORDER BY m.position ASC`,
      [dayId],
    );
    const meals = await Promise.all(mealRows.map(async (meal: any) => {
      const { rows: items } = await db.query(
        `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
         FROM nutrition_plan_template_meal_items i
         JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
         WHERE i.meal_id = ? ORDER BY i.position ASC`,
        [meal.id],
      );
      return { ...meal, items };
    }));
    res.json(meals);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.post('/:id/days/:dayId/meals', requireSuperadmin, async (req, res, next) => {
  const { id, dayId } = req.params as { id: string; dayId: string };
  if (!(await baseDayExists(id, dayId))) return res.status(404).json({ error: 'Day not found' });
  const { notes } = req.body;
  // #3841: the meal is its Base Meal (`base_meal_id`); no name or slug is stored beside it.
  const baseMeal = await resolveBaseMealInput(req.body);
  if (baseMeal.kind === 'error') return res.status(400).json({ error: baseMeal.message });
  if (baseMeal.kind === 'absent') return res.status(400).json({ error: 'base_meal_id is required' });
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM nutrition_plan_template_meals WHERE nutrition_plan_template_day_id = ?',
      [dayId],
    );
    const { insertId } = await db.query(
      'INSERT INTO nutrition_plan_template_meals (gym_id, nutrition_plan_template_day_id, base_meal_id, notes, position) VALUES (NULL, ?, ?, ?, ?)',
      [dayId, baseMeal.id, notes ?? null, posRows[0].next_position],
    );
    const meal = await fetchMealWithItems(insertId, getRequestLocale(req));
    res.status(201).json(meal);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.put('/:id/days/:dayId/meals/reorder', requireSuperadmin, async (req, res, next) => {
  const { id, dayId } = req.params as { id: string; dayId: string };
  if (!(await baseDayExists(id, dayId))) return res.status(404).json({ error: 'Day not found' });
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0) {
    return res.status(400).json({ error: 'order must be a non-empty array of meal ids' });
  }
  try {
    await db.transaction(async (tx) => reorder(tx, 'nutrition_plan_template_meals', 'nutrition_plan_template_day_id', dayId, order));
    const { rows: mealRows } = await db.query(
      `${mealSelect(getRequestLocale(req))} WHERE m.nutrition_plan_template_day_id = ? AND m.gym_id IS NULL ORDER BY m.position ASC`,
      [dayId],
    );
    const meals = await Promise.all(mealRows.map(async (meal: any) => {
      const { rows: items } = await db.query(
        `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
         FROM nutrition_plan_template_meal_items i
         JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
         WHERE i.meal_id = ? ORDER BY i.position ASC`,
        [meal.id],
      );
      return { ...meal, items };
    }));
    res.json(meals);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.put('/:id/days/:dayId/meals/:mealId', requireSuperadmin, async (req, res, next) => {
  const { dayId, mealId } = req.params as { dayId: string; mealId: string };
  if (!(await baseMealExists(dayId, mealId))) return res.status(404).json({ error: 'Meal not found' });
  const updates: string[] = [];
  const params: any[] = [];
  const { notes } = req.body;
  const baseMeal = await resolveBaseMealInput(req.body, db, { table: 'nutrition_plan_template_meals', mealId });
  if (baseMeal.kind === 'error') return res.status(400).json({ error: baseMeal.message });
  if (baseMeal.kind === 'ok') {
    updates.push('base_meal_id = ?'); params.push(baseMeal.id);
  }
  if ('notes' in req.body) { updates.push('notes = ?'); params.push(notes ?? null); }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
  params.push(mealId, dayId);
  try {
    await db.query(
      `UPDATE nutrition_plan_template_meals SET ${updates.join(', ')} WHERE id = ? AND nutrition_plan_template_day_id = ?`,
      params,
    );
    res.json(await fetchMealWithItems(mealId, getRequestLocale(req)));
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.delete('/:id/days/:dayId/meals/:mealId', requireSuperadmin, async (req, res, next) => {
  const { dayId, mealId } = req.params as { dayId: string; mealId: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM nutrition_plan_template_meals WHERE id = ? AND nutrition_plan_template_day_id = ? AND gym_id IS NULL',
      [mealId, dayId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Meal not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Meal Items ──────────────────────────────────────────────────────────── */

platformNutritionPlanTemplatesRouter.post('/:id/days/:dayId/meals/:mealId/items', requireSuperadmin, async (req, res, next) => {
  const { dayId, mealId } = req.params as { dayId: string; mealId: string };
  if (!(await baseMealExists(dayId, mealId))) return res.status(404).json({ error: 'Meal not found' });
  const { nutrition_library_item_id, component_type, quantity, unit } = req.body;
  if (!nutrition_library_item_id) return res.status(400).json({ error: 'nutrition_library_item_id is required' });
  if (!isComponentType(COMPONENT_TYPES, component_type)) {
    return res.status(400).json({ error: `component_type must be one of: ${COMPONENT_TYPES.join(', ')}` });
  }
  if (!(await libraryItemExists(Number(nutrition_library_item_id)))) {
    return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
  }
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM nutrition_plan_template_meal_items WHERE meal_id = ?',
      [mealId],
    );
    const { insertId } = await db.query(
      'INSERT INTO nutrition_plan_template_meal_items (gym_id, meal_id, nutrition_library_item_id, base_nutrition_library_item_id, component_type, quantity, unit, position) VALUES (NULL, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?, ?, ?)',
      [mealId, Number(nutrition_library_item_id), Number(nutrition_library_item_id), component_type, quantity != null ? Number(quantity) : null, unit ?? null, posRows[0].next_position],
    );
    const { rows } = await db.query(
      `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
       FROM nutrition_plan_template_meal_items i
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
       WHERE i.id = ?`,
      [insertId],
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.put('/:id/days/:dayId/meals/:mealId/items/reorder', requireSuperadmin, async (req, res, next) => {
  const { dayId, mealId } = req.params as { dayId: string; mealId: string };
  const order = req.body.order;
  if (!Array.isArray(order) || order.length === 0 || !order.every((v: unknown) => Number.isInteger(v))) {
    return res.status(400).json({ error: 'order must be a non-empty array of item ids' });
  }
  try {
    if (!(await baseMealExists(dayId, mealId))) return res.status(404).json({ error: 'Meal not found' });
    const { rows: current } = await db.query('SELECT id FROM nutrition_plan_template_meal_items WHERE meal_id = ? AND gym_id IS NULL', [mealId]);
    const currentIds = current.map((r: any) => Number(r.id)).sort((a: number, b: number) => a - b);
    const requested = [...order].sort((a: number, b: number) => a - b);
    if (currentIds.length !== requested.length || currentIds.some((v: number, i: number) => v !== requested[i])) {
      return res.status(400).json({ error: 'order must list every item of the meal exactly once' });
    }
    await db.transaction(async (tx) => reorder(tx, 'nutrition_plan_template_meal_items', 'meal_id', mealId, order));
    const { rows } = await db.query(
      `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              i.component_type, i.quantity, i.unit, i.position, nli.image_url AS item_image_url
       FROM nutrition_plan_template_meal_items i
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
       WHERE i.meal_id = ?
       ORDER BY i.position ASC`,
      [mealId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.delete('/:id/days/:dayId/meals/:mealId/items/:itemId', requireSuperadmin, async (req, res, next) => {
  const { mealId, itemId } = req.params as { mealId: string; itemId: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM nutrition_plan_template_meal_items WHERE id = ? AND meal_id = ?',
      [itemId, mealId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Item not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Restrictions ────────────────────────────────────────────────────────── */

platformNutritionPlanTemplatesRouter.get('/:id/restrictions', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
    const { rows } = await db.query(
      `SELECT r.*, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))}, (SELECT GROUP_CONCAT(nlc.slug ORDER BY nlc.id SEPARATOR ', ') FROM nutrition_library_item_category_catalogue nlic JOIN nutrition_library_categories nlc ON nlc.id = nlic.category_id WHERE nlic.item_id = nli.id) AS item_category, nli.image_url AS item_image_url
       FROM nutrition_plan_template_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.nutrition_plan_template_id = ? AND r.gym_id IS NULL
       ORDER BY r.position ASC`,
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.post('/:id/restrictions', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
  const { nutrition_library_item_id, applies_all_days } = req.body;
  if (!nutrition_library_item_id) return res.status(400).json({ error: 'nutrition_library_item_id is required' });
  if (!(await libraryItemExists(Number(nutrition_library_item_id)))) {
    return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
  }
  try {
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM nutrition_plan_template_restrictions WHERE nutrition_plan_template_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO nutrition_plan_template_restrictions (gym_id, nutrition_plan_template_id, nutrition_library_item_id, base_nutrition_library_item_id, applies_all_days, position) VALUES (NULL, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?), ?, ?)',
      [id, Number(nutrition_library_item_id), Number(nutrition_library_item_id), applies_all_days != null ? Number(applies_all_days) : 1, posRows[0].next_position],
    );
    const { rows } = await db.query(
      `SELECT r.*, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))}, (SELECT GROUP_CONCAT(nlc.slug ORDER BY nlc.id SEPARATOR ', ') FROM nutrition_library_item_category_catalogue nlic JOIN nutrition_library_categories nlc ON nlc.id = nlic.category_id WHERE nlic.item_id = nli.id) AS item_category, nli.image_url AS item_image_url
       FROM nutrition_plan_template_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.id = ?`,
      [insertId],
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.delete('/:id/restrictions/:rid', requireSuperadmin, async (req, res, next) => {
  const { id, rid } = req.params as { id: string; rid: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM nutrition_plan_template_restrictions WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [rid, id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Restriction not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});

/* ── Goals ───────────────────────────────────────────────────────────────── */

platformNutritionPlanTemplatesRouter.get('/:id/goals', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  try {
    if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
    const { rows } = await db.query(
      goalRowsSql('nutrition_plan_template_goals', 'g.nutrition_plan_template_id = ? AND g.gym_id IS NULL', getRequestLocale(req)),
      [id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.post('/:id/goals', requireSuperadmin, async (req, res, next) => {
  const { id } = req.params as { id: string };
  if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
  const { item_name, quantity, unit, frequency, applies_all_days, nutrition_library_item_id } = req.body;
  // #4698: both optional, independently.
  const goalQuantity = parseGoalQuantity(quantity);
  if ('error' in goalQuantity) return res.status(400).json({ error: goalQuantity.error });
  const goalUnit = parseGoalUnit(unit);
  if ('error' in goalUnit) return res.status(400).json({ error: goalUnit.error });
  // #932: a Base template's goal may only be illustrated by a System food —
  // its goals are copied into every gym that clones it.
  const illustration = parseGoalIllustrationInput(nutrition_library_item_id);
  if ('error' in illustration) return res.status(400).json({ error: illustration.error });
  try {
    // #4671: a goal of the System Nutrition Goals catalogue.
    const goalErr = await validateNutritionPlanGoal(null, item_name);
    if (goalErr) return res.status(400).json({ error: goalErr });
    const illustrationErr = await validateGoalIllustration(null, illustration.id);
    if (illustrationErr) return res.status(400).json({ error: illustrationErr });
    const { rows: posRows } = await db.query(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM nutrition_plan_template_goals WHERE nutrition_plan_template_id = ?',
      [id],
    );
    const { insertId } = await db.query(
      'INSERT INTO nutrition_plan_template_goals (gym_id, nutrition_plan_template_id, item_name, quantity, unit, frequency, applies_all_days, position, nutrition_library_item_id, base_nutrition_library_item_id) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_nutrition_library_items WHERE id = ?))',
      [id, item_name, goalQuantity.value, goalUnit.value, frequency?.trim() ?? 'daily', applies_all_days != null ? Number(applies_all_days) : 1, posRows[0].next_position, illustration.id, illustration.id],
    );
    const { rows } = await db.query(goalRowsSql('nutrition_plan_template_goals', 'g.id = ?', getRequestLocale(req)), [insertId]);
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// Set or clear the System food that illustrates a Base template's goal (#932).
platformNutritionPlanTemplatesRouter.put('/:id/goals/:gid', requireSuperadmin, async (req, res, next) => {
  const { id, gid } = req.params as { id: string; gid: string };
  const { nutrition_library_item_id } = req.body ?? {};
  if (nutrition_library_item_id === undefined) {
    return res.status(400).json({ error: 'nutrition_library_item_id is required (an id, or null to clear)' });
  }
  const illustration = parseGoalIllustrationInput(nutrition_library_item_id);
  if ('error' in illustration) return res.status(400).json({ error: illustration.error });
  try {
    if (!(await baseTemplateExists(id))) return res.status(404).json({ error: 'Template not found' });
    const illustrationErr = await validateGoalIllustration(null, illustration.id);
    if (illustrationErr) return res.status(400).json({ error: illustrationErr });
    const { rowCount } = await db.query(
      'UPDATE nutrition_plan_template_goals SET nutrition_library_item_id = (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL), base_nutrition_library_item_id = (SELECT id FROM base_nutrition_library_items WHERE id = ?) WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [illustration.id, illustration.id, gid, id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Goal not found' });
    const { rows } = await db.query(goalRowsSql('nutrition_plan_template_goals', 'g.id = ?', getRequestLocale(req)), [gid]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});

platformNutritionPlanTemplatesRouter.delete('/:id/goals/:gid', requireSuperadmin, async (req, res, next) => {
  const { id, gid } = req.params as { id: string; gid: string };
  try {
    const { rowCount } = await db.query(
      'DELETE FROM nutrition_plan_template_goals WHERE id = ? AND nutrition_plan_template_id = ? AND gym_id IS NULL',
      [gid, id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Goal not found' });
    res.status(204).send();
  } catch (err) { next(err); }
});
