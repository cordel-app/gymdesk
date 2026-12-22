import type { Request, RequestHandler, Response, Router } from 'express';
import { db } from '../infra/db';
import { getRequestLocale, type SupportedLocale } from '../infra/locale';
import { localizedNameExpr } from '../domain/nutritionLibrary';
import { parseNutritionFrequency } from '../domain/nutritionFrequency';
import { parseGoalQuantity, parseGoalUnit } from '../domain/nutritionPlanGoalAmount';
import { goalRowsSql, parseGoalIllustrationInput, validateGoalIllustration } from './nutrition-goal-illustration';
import { validateNutritionPlanGoal } from './nutrition-plan-goal-catalogue';

/**
 * #4699 — editing the Dietary Restrictions and Nutrition Goals of a plan, once for the three
 * routers that hold them (gym template, Assigned Nutrition Plan, Cordel Base template):
 *
 *   PUT /:id/restrictions-frequency   the one frequency all the plan's restrictions share
 *   PUT /:id/restrictions/reorder     { order: [ids] }
 *   PUT /:id/restrictions/:rid        the food it forbids
 *   PUT /:id/goals/reorder            { order: [ids] }
 *   PUT /:id/goals/:gid               any field of the goal
 *
 * An entry is always updated in place: its id is what a member's completions
 * (`nutrition_requirement_logs`) point at. A restriction has no frequency of its own.
 */
type RestrictionsTable = 'nutrition_plan_template_restrictions' | 'member_nutrition_plan_restrictions';
type GoalsTable = 'nutrition_plan_template_goals' | 'member_nutrition_plan_goals';

export interface PlanRequirementsScope {
  /** The router's own write permission. */
  guard: RequestHandler;
  planTable: 'nutrition_plan_templates' | 'member_nutrition_plans';
  parentColumn: 'nutrition_plan_template_id' | 'member_nutrition_plan_id';
  restrictionsTable: RestrictionsTable;
  goalsTable: GoalsTable;
  /** The gym that owns the plan, `null` for a Cordel Base template. */
  gymIdOf: (req: Request) => string | null;
  /** Who is writing, for the plan row's `modified_by`. */
  actorOf: (req: Request) => string | null;
  /** True when the plan can be written; otherwise the router's own 403/404/409 has been sent. */
  ensureWritable: (req: Request, res: Response, id: string) => Promise<boolean>;
}

/** A plan's restrictions with the food's localized name, categories and image, in plan order. */
export function restrictionRowsSql(table: RestrictionsTable, where: string, locale: SupportedLocale): string {
  return `SELECT r.*, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', locale)},
                 (SELECT GROUP_CONCAT(nlc.slug ORDER BY nlc.id SEPARATOR ', ')
                    FROM nutrition_library_item_category_catalogue nlic
                    JOIN nutrition_library_categories nlc ON nlc.id = nlic.category_id
                   WHERE nlic.item_id = nli.id) AS item_category,
                 nli.image_url AS item_image_url
          FROM ${table} r
          JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
          WHERE ${where}
          ORDER BY r.position ASC, r.id ASC`;
}

/** The two columns a food reference is written to (#1849 stage F5); binds the id twice. */
const SET_FOOD_SQL = [
  'nutrition_library_item_id = (SELECT id FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL)',
  'base_nutrition_library_item_id = (SELECT id FROM base_nutrition_library_items WHERE id = ?)',
];

export function mountPlanRequirementRoutes(router: Router, scope: PlanRequirementsScope): void {
  const { guard, planTable, parentColumn, restrictionsTable, goalsTable, gymIdOf, actorOf, ensureWritable } = scope;

  router.put('/:id/restrictions-frequency', guard, async (req, res, next) => {
    const { id } = req.params as { id: string };
    const raw = req.body?.frequency;
    if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'frequency is required' });
    const frequency = parseNutritionFrequency(raw);
    if ('error' in frequency) return res.status(400).json({ error: frequency.error });
    try {
      if (!(await ensureWritable(req, res, id))) return;
      await db.query(
        `UPDATE ${planTable} SET restrictions_frequency = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id <=> ?`,
        [frequency.value, actorOf(req), id, gymIdOf(req)],
      );
      res.json({ restrictions_frequency: frequency.value });
    } catch (err) { next(err); }
  });

  /** `order` must name every row of the list once: a partial order would leave the rest undefined. */
  const reorderHandler = (table: RestrictionsTable | GoalsTable): RequestHandler => async (req, res, next) => {
    const { id } = req.params as { id: string };
    const order = req.body?.order;
    if (!Array.isArray(order) || order.length === 0 || !order.every((v) => Number.isInteger(v) && v > 0)) {
      return res.status(400).json({ error: 'order must be a non-empty array of ids' });
    }
    try {
      if (!(await ensureWritable(req, res, id))) return;
      const applied = await db.transaction(async (tx) => {
        const { rows } = await tx.query<{ id: number }>(
          `SELECT id FROM ${table} WHERE ${parentColumn} = ? AND gym_id <=> ? FOR UPDATE`, [id, gymIdOf(req)]);
        const wanted = new Set<number>(order);
        if (wanted.size !== order.length || rows.length !== order.length || !rows.every((r) => wanted.has(Number(r.id)))) return false;
        await tx.query(
          `UPDATE ${table} SET position = FIELD(id, ${order.map(() => '?').join(', ')}) WHERE ${parentColumn} = ? AND gym_id <=> ?`,
          [...order, id, gymIdOf(req)],
        );
        return true;
      });
      if (!applied) return res.status(400).json({ error: 'order must contain every entry of the list exactly once' });
      res.status(204).send();
    } catch (err) { next(err); }
  };

  /** Updates one row of the plan in place; false when the plan has no such row. */
  async function updateRow(req: Request, table: RestrictionsTable | GoalsTable, rowId: string, sets: string[], params: unknown[]): Promise<boolean> {
    const where = `id = ? AND ${parentColumn} = ? AND gym_id <=> ?`;
    const key = [rowId, req.params.id, gymIdOf(req)];
    const { rows } = await db.query(`SELECT id FROM ${table} WHERE ${where}`, key);
    if (rows.length === 0) return false;
    await db.query(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${where}`, [...params, ...key]);
    return true;
  }

  router.put('/:id/restrictions/reorder', guard, reorderHandler(restrictionsTable));

  router.put('/:id/restrictions/:rid', guard, async (req, res, next) => {
    const { id, rid } = req.params as { id: string; rid: string };
    const { nutrition_library_item_id, applies_all_days } = req.body ?? {};
    const sets: string[] = [];
    const params: unknown[] = [];
    try {
      if (!(await ensureWritable(req, res, id))) return;
      if (nutrition_library_item_id !== undefined) {
        const food = parseGoalIllustrationInput(nutrition_library_item_id);
        // The same foods an illustration may name: visible to the plan's scope and not deleted.
        if ('error' in food || food.id === null || (await validateGoalIllustration(gymIdOf(req), food.id))) {
          return res.status(400).json({ error: 'nutrition_library_item_id is not a valid nutrition library item' });
        }
        sets.push(...SET_FOOD_SQL);
        params.push(food.id, food.id);
      }
      if (applies_all_days !== undefined) { sets.push('applies_all_days = ?'); params.push(Number(applies_all_days)); }
      if (sets.length === 0) return res.status(400).json({ error: 'No fields to update' });
      if (!(await updateRow(req, restrictionsTable, rid, sets, params))) return res.status(404).json({ error: 'Restriction not found' });
      const { rows } = await db.query(restrictionRowsSql(restrictionsTable, 'r.id = ?', getRequestLocale(req)), [rid]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.put('/:id/goals/reorder', guard, reorderHandler(goalsTable));

  // Every field: absent keeps. `null` clears the illustration (#932), the quantity and the unit (#4698).
  router.put('/:id/goals/:gid', guard, async (req, res, next) => {
    const { id, gid } = req.params as { id: string; gid: string };
    const { item_name, quantity, unit, frequency, applies_all_days, nutrition_library_item_id } = req.body ?? {};
    const sets: string[] = [];
    const params: unknown[] = [];
    try {
      if (!(await ensureWritable(req, res, id))) return;
      if (nutrition_library_item_id !== undefined) {
        const illustration = parseGoalIllustrationInput(nutrition_library_item_id);
        if ('error' in illustration) return res.status(400).json({ error: illustration.error });
        const illustrationErr = await validateGoalIllustration(gymIdOf(req), illustration.id);
        if (illustrationErr) return res.status(400).json({ error: illustrationErr });
        sets.push(...SET_FOOD_SQL);
        params.push(illustration.id, illustration.id);
      }
      if (item_name !== undefined) {
        // #4671: the Nutrition Goals catalogue of the plan's scope decides, as on create.
        const goalErr = await validateNutritionPlanGoal(gymIdOf(req), item_name);
        if (goalErr) return res.status(400).json({ error: goalErr });
        sets.push('item_name = ?'); params.push(item_name);
      }
      if (quantity !== undefined) {
        const parsed = parseGoalQuantity(quantity);
        if ('error' in parsed) return res.status(400).json({ error: parsed.error });
        sets.push('quantity = ?'); params.push(parsed.value);
      }
      if (unit !== undefined) {
        const parsed = parseGoalUnit(unit);
        if ('error' in parsed) return res.status(400).json({ error: parsed.error });
        sets.push('unit = ?'); params.push(parsed.value);
      }
      if (frequency !== undefined) {
        const parsed = parseNutritionFrequency(frequency);
        if ('error' in parsed) return res.status(400).json({ error: parsed.error });
        sets.push('frequency = ?'); params.push(parsed.value);
      }
      if (applies_all_days !== undefined) { sets.push('applies_all_days = ?'); params.push(Number(applies_all_days)); }
      if (sets.length === 0) return res.status(400).json({ error: 'No fields to update' });
      if (!(await updateRow(req, goalsTable, gid, sets, params))) return res.status(404).json({ error: 'Goal not found' });
      const { rows } = await db.query(goalRowsSql(goalsTable, 'g.id = ?', getRequestLocale(req)), [gid]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });
}
