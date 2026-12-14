import { BASE_LOCALE, SupportedLocale, normalizeLocale } from '../infra/locale';
import { currentRequestLocale } from '../infra/requestChannel';
import { localizedGoalColumn } from './nutritionGoalTranslations';

/**
 * #4380 — the name an Assigned Personal Goal is shown under, in the viewer's
 * language, and the one place that decides it for both the staff router
 * (`/member-personal-goals`) and the member's own (`/me/personal-goals`).
 *
 * `member_personal_goals.goal_name` is the English snapshot taken when the goal
 * was assigned (#1034, migration 218) and stays what it is. The displayed name
 * is the goal's stored translation for the request locale
 * (`personal_goal_translation_catalogue`, #1719: a gym's own goal, an imported
 * copy and a System goal alike), with #967's fallback to the base name when the
 * locale has none or a blank one — **but only while the snapshot still is that
 * base name**. A goal the gym renamed after assigning it keeps the name the
 * member was assigned (#1034 §7/§12): its translations describe the new name,
 * so reading them would rename an existing assignment through the back door.
 * A row assigned before migration 218 has no snapshot and reads the catalogue,
 * as it always did.
 *
 * Expects the assignment aliased `mpg` and the catalogue row `pg`.
 */
export function assignedGoalDisplayNameSql(locale: SupportedLocale): string {
  return `CASE WHEN mpg.goal_name IS NULL OR mpg.goal_name = pg.name
            THEN ${localizedGoalColumn('name', 'pg', locale, 'personal')}
            ELSE mpg.goal_name END AS goal_display_name`;
}

/** The current request's locale (`x-locale`, then `Accept-Language`), else the base locale. */
export function assignedGoalLocale(): SupportedLocale {
  return normalizeLocale(currentRequestLocale()) ?? BASE_LOCALE;
}
