import type { RequestHandler } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { getRequestLocale, type SupportedLocale } from '../infra/locale';
import { localizedGoalColumn } from '../domain/nutritionGoalTranslations';
import { SYSTEM_PERSONAL_GOALS } from '../domain/goalLibrary';

/**
 * #4671 — which Nutrition Goals a plan goal (`item_name` of
 * `nutrition_plan_template_goals` / `member_nutrition_plan_goals`) may name.
 *
 * The answer is the **Nutrition Goals catalogue** (`nutrition_goal_catalogue`),
 * never a list in code: a plan goal's `item_name` is the `entity_slug` of a live
 * catalogue row visible to the plan's scope —
 *
 *   - a Base (Cordel) template (`gymId === null`): the System goals only, because
 *     its goals are copied into every gym that clones it;
 *   - a gym template or an Assigned Nutrition Plan: the System goals plus the
 *     gym's own, the catalogue's existing visibility (`gymFacingGoalScopeSql`).
 *
 * Personal Goals are a separate catalogue and never qualify. Their seeded slugs
 * (`weight_loss` … `energy`) were on the routers' old hardcoded list; they are
 * excluded here explicitly as well, so no catalogue row can ever reintroduce
 * one. Plan goals that already hold such a value are left as they are (see
 * `docs/changelog.md`, #4671): readable and removable, not re-writable.
 *
 * One module, used by the gym template router, the Assigned Nutrition Plan
 * router and Cordel's Base template router, so the three cannot disagree.
 */

const PERSONAL_GOAL_SLUGS: readonly string[] = SYSTEM_PERSONAL_GOALS.map((g) => g.slug);
const PERSONAL_GOAL_SLUGS_SQL = PERSONAL_GOAL_SLUGS.map((s) => `'${s}'`).join(', ');

/** The catalogue rows a scope may use; binds the gym id when there is one. */
function scopeSql(gymId: string | null): { where: string; params: unknown[] } {
  const visibility = gymId === null ? 'c.gym_id IS NULL' : '(c.gym_id IS NULL OR c.gym_id = ?)';
  return {
    where: `${visibility} AND c.status <> 'deleted'
            AND c.entity_slug IS NOT NULL AND c.entity_slug <> ''
            AND c.entity_slug NOT IN (${PERSONAL_GOAL_SLUGS_SQL})`,
    params: gymId === null ? [] : [gymId],
  };
}

export interface NutritionPlanGoalOption {
  /** The value a plan goal stores as `item_name`. */
  slug: string;
  /** The goal's name for the request locale (base name as fallback). */
  name: string;
  /** `true` for a System (Base) goal, `false` for the gym's own. */
  is_system: boolean;
  /** #4699: the catalogue goal's own image, for the selector's thumbnail. */
  image_url: string | null;
  image_thumbnail_url: string | null;
}

/**
 * The selector's options for a scope, ordered by name. A gym goal whose slug a
 * System goal already holds is the same `item_name`, so it is offered once, as
 * the System goal.
 */
export async function listNutritionPlanGoalOptions(gymId: string | null, locale: SupportedLocale): Promise<NutritionPlanGoalOption[]> {
  const { where, params } = scopeSql(gymId);
  const { rows } = await db.query<{ slug: string; name: string; gym_id: number | null; image_url: string | null; image_thumbnail_url: string | null }>(
    `SELECT c.entity_slug AS slug, ${localizedGoalColumn('name', 'c', locale, 'nutrition')} AS name, c.gym_id, c.image_url, c.image_thumbnail_url
       FROM nutrition_goal_catalogue c
      WHERE ${where}
      ORDER BY (c.gym_id IS NULL) DESC, c.name ASC, c.id ASC`,
    params,
  );
  const seen = new Set<string>();
  const options: NutritionPlanGoalOption[] = [];
  for (const row of rows) {
    const key = row.slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ slug: row.slug, name: row.name, is_system: row.gym_id === null, image_url: row.image_url, image_thumbnail_url: row.image_thumbnail_url });
  }
  return options.sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** `null` when `itemName` names a goal of the scope's catalogue; the 400 message otherwise. */
export async function validateNutritionPlanGoal(gymId: string | null, itemName: unknown): Promise<string | null> {
  if (typeof itemName !== 'string' || itemName.trim() === '') {
    return 'item_name is required: the slug of a Nutrition Goal from the Nutrition Goals catalogue';
  }
  const { where, params } = scopeSql(gymId);
  const { rows } = await db.query(
    `SELECT 1 FROM nutrition_goal_catalogue c WHERE ${where} AND c.entity_slug = ? LIMIT 1`,
    [...params, itemName],
  );
  if (rows.length > 0) return null;
  return gymId === null
    ? 'item_name must be the slug of a System Nutrition Goal (GET /goal-options lists them)'
    : 'item_name must be the slug of a Nutrition Goal available to this gym (GET /goal-options lists them)';
}

/**
 * The localized catalogue name of a plan goal row (alias `g`), resolved in the
 * plan's own scope — the gym's goal when it holds the slug, else the System
 * one. `NULL` when no catalogue row has the slug (a legacy value).
 */
export function planGoalNameColumnSql(locale: SupportedLocale): string {
  return `(SELECT ${localizedGoalColumn('name', 'gc', locale, 'nutrition')}
             FROM nutrition_goal_catalogue gc
            WHERE gc.entity_slug = g.item_name AND (gc.gym_id IS NULL OR gc.gym_id = g.gym_id)
            ORDER BY (gc.status = 'deleted') ASC, (gc.gym_id IS NULL) DESC, gc.id ASC
            LIMIT 1) AS goal_name`;
}

/** `GET <router>/goal-options` for a gym-scoped router. Registered before `/:id`. */
export function goalOptionsHandler(scope: 'gym' | 'base'): RequestHandler {
  return async (req, res, next) => {
    try {
      const gymId = scope === 'base' ? null : getTenantContext(req).gymId;
      res.json({ goals: await listNutritionPlanGoalOptions(gymId, getRequestLocale(req)) });
    } catch (err) { next(err); }
  };
}
