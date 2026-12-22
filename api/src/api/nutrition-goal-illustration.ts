import { SYSTEM_GOALS } from '../domain/goalLibrary';
import { db } from '../infra/db';
import type { SupportedLocale } from '../infra/locale';
import { localizedGoalColumn } from '../domain/nutritionGoalTranslations';
import { planGoalNameColumnSql } from './nutrition-plan-goal-catalogue';

/**
 * #932 — the food that illustrates a Nutrition Goal.
 *
 * A goal's `item_name` is the slug of a Nutrition Goals catalogue row (#4671), not
 * a food, so it carries no picture of its own. Staff may pick a Nutrition
 * Library food to illustrate it (`nutrition_library_item_id`, migration 233),
 * and that food's own `image_url` is what the member sees — the one image
 * source My Nutrition already has. This module is the one place a request's
 * value is judged and the one SQL that reads the pair back, shared by the
 * gym's template router, the member-plan router and Cordel's platform router.
 *
 * Three answers, as every nullable FK here has: absent keeps (on an update),
 * `null`/`''` clears, an id must be a food the caller may use — visible to the
 * gym (a System row or its own) and not soft-deleted; a platform template may
 * only name a System food, because its goals are copied into every gym.
 */

/**
 * #1717 — a plan goal's `item_name` is the slug of a System Nutrition Goal
 * where one exists (weight_loss … energy), and that catalogue row owns the
 * goal's image. It is resolved by this join on every read, never copied onto
 * the template or the member plan, so replacing the goal's image reaches
 * every plan at once. A goal with no catalogue row (protein, water, …) or a
 * row with no image reads `NULL`, and the food illustration (#932), then the
 * standard fallback, apply. Alias `g` is the plan-goal table.
 */
/**
 * #2951 stage 3: a Base goal Cordel creates now gets a slug generated from its name, so
 * one named "Water" would read `water` and silently illustrate every plan's water goal.
 * The join therefore matches only the seeded slugs, the only ones it ever matched.
 */
const SEEDED_GOAL_SLUGS = [...new Set([...SYSTEM_GOALS.personal, ...SYSTEM_GOALS.nutrition].map((g) => g.slug))];
export const NUTRITION_GOAL_IMAGE_JOIN_SQL = `LEFT JOIN base_nutrition_goals ng
            ON ng.slug = g.item_name AND ng.deleted_at IS NULL
           AND ng.slug IN (${SEEDED_GOAL_SLUGS.map((s) => `'${s}'`).join(', ')})`;
export const NUTRITION_GOAL_IMAGE_COLUMNS_SQL = `ng.image_url AS goal_image_url, ng.image_thumbnail_url AS goal_image_thumbnail_url`;

/**
 * #3377 — the System Nutrition Goal's own name and description for the request
 * locale (base value as fallback), so a clicked goal thumbnail opens the shared
 * image modal with the goal's text. `NULL` for a goal with no catalogue row.
 */
export function nutritionGoalTextColumnsSql(locale: SupportedLocale): string {
  return `${localizedGoalColumn('name', 'ng', locale, 'base_nutrition')} AS goal_display_name,
                 ${localizedGoalColumn('description', 'ng', locale, 'base_nutrition')} AS goal_display_description`;
}

export function parseGoalIllustrationInput(value: unknown): { id: number | null } | { error: string } {
  if (value === null || value === undefined || value === '') return { id: null };
  const id = typeof value === 'number' ? value : parseInt(String(value), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return { error: 'nutrition_library_item_id must be a positive integer' };
  }
  return { id };
}

/** `null` when the food may illustrate a goal of this scope; the error otherwise. */
export async function validateGoalIllustration(gymId: string | null, id: number | null): Promise<string | null> {
  if (id === null) return null;
  const { rows } = gymId === null
    ? await db.query<{ id: number }>(
      `SELECT id FROM nutrition_library_item_catalogue WHERE id = ? AND gym_id IS NULL AND status <> 'deleted'`,
      [id],
    )
    : await db.query<{ id: number }>(
      `SELECT id FROM nutrition_library_item_catalogue
        WHERE id = ? AND (gym_id IS NULL OR gym_id = ?) AND status <> 'deleted'`,
      [id, gymId],
    );
  return rows.length > 0 ? null : 'Nutrition library item not found, or not available to illustrate a goal';
}

/**
 * The goal rows of a template or a member plan with the illustrating food's
 * name and image beside them (`illustration_name`, `illustration_image_url`),
 * both `null` for a goal that names none. `where` is appended after the
 * table alias `g`.
 */
export function goalRowsSql(table: 'nutrition_plan_template_goals' | 'member_nutrition_plan_goals', where: string, locale: SupportedLocale): string {
  // The effective id is reported under the column's own name, after `g.*` so it wins (#1849 F4).
  return `SELECT g.*, COALESCE(g.base_nutrition_library_item_id, g.nutrition_library_item_id) AS nutrition_library_item_id,
                 nli.name AS illustration_name, nli.image_url AS illustration_image_url,
                 ${NUTRITION_GOAL_IMAGE_COLUMNS_SQL},
                 ${nutritionGoalTextColumnsSql(locale)},
                 ${planGoalNameColumnSql(locale)}
          FROM ${table} g
          LEFT JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(g.base_nutrition_library_item_id, g.nutrition_library_item_id)
          ${NUTRITION_GOAL_IMAGE_JOIN_SQL}
          WHERE ${where}
          ORDER BY g.position ASC, g.id ASC`;
}
