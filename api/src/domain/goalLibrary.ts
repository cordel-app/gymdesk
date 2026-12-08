import type { TranslatedGoalKind } from './nutritionGoalTranslations';
/**
 * #947 — the Nutrition Library's two goal catalogues: **Personal Goals** (what
 * the member wants to achieve) and **Nutrition Goals** (what the plan should
 * target nutritionally).
 *
 * This module is the one place that decides what the two have in common: the
 * kinds themselves, the table each lives in, the audit entity type each records
 * under, and the System rows migration 206 seeds. Everything else about them is
 * identical by construction, which is why one router factory serves both on the
 * gym side and one on the platform side — and why a third goal catalogue would
 * be a line here plus a table, not a third router.
 *
 * They are deliberately **two tables** and not one with a `kind` column: §8 of
 * the ticket keeps the concepts separate in the data model as well as the UI,
 * and the two are on diverging paths — since #1034 a **Personal** Goal carries a
 * measurable target (migration 218) while a Nutrition Goal's own target values
 * ("2,000 kcal") are still a later ticket's, which is exactly the divergence a
 * discriminator column could not express. `MEASURABLE_GOAL_KINDS` below is the
 * one place that says which kinds have the pair.
 *
 * Ownership is the Foods library's, unchanged (§5): `gym_id IS NULL` is a
 * **System** row, administered from Cordel and read-only to every gym; a
 * non-NULL `gym_id` is that gym's own. Soft delete is `status = 'deleted'`.
 */

export const GOAL_LIBRARY_KINDS = ['personal', 'nutrition'] as const;
export type GoalLibraryKind = (typeof GOAL_LIBRARY_KINDS)[number];

/** The table each kind lives in. Mirrored by migration 206. */
export const GOAL_LIBRARY_TABLES: Record<GoalLibraryKind, 'personal_goals' | 'nutrition_goals'> = {
  personal: 'personal_goals',
  nutrition: 'nutrition_goals',
};

/**
 * The `recordAudit({ entityType })` value each kind writes under. Both carry an
 * `AUDIT_ENTITY_REGISTRY` entry (`api/src/infra/audit-registry.ts`) — without one
 * the rows write but carry no `entity_name` and the type never reaches the Audit
 * Log's entity-type filter.
 */
export const GOAL_LIBRARY_AUDIT_ENTITIES: Record<GoalLibraryKind, string> = {
  personal: 'personal_goal',
  nutrition: 'nutrition_goal',
};

/**
 * The `feature_flags` key each kind is mounted behind (`app.ts`), declared here
 * because it is the same per-kind fact the table and the audit entity are:
 * **Nutrition Goals** is a tab of the Nutrition Library and rides its key,
 * while **Personal Goals** has its own (migration 211, #948 §8 — gating it on
 * the Library's would 403 a section of a different domain).
 *
 * Since #1070 the key is also what the permission guards are given, so a
 * feature-level override (`FEATURE_PERMISSION_OVERRIDES`) applies to exactly the
 * catalogue it names: a Personal Trainer has `RW` on Personal Goals and the
 * module's `R_ASSIGNED` on Nutrition Goals, from one declaration and no branch
 * on the kind.
 */
export const GOAL_LIBRARY_FEATURE_KEYS: Record<GoalLibraryKind, string> = {
  personal: 'nutrition.personal_goals',
  nutrition: 'nutrition.nutrition_library',
};

/**
 * #1849 stage 2c — what a gym-facing **read** selects from. Personal Goals read
 * the `personal_goal_catalogue` view (System goals from `base_personal_goals`, a
 * gym's own from `personal_goals`) and Nutrition Goals the `nutrition_goal_catalogue` view
 * (#1849 N3, the same shape over `base_nutrition_goals` / `nutrition_goals`). Writes always
 * target `GOAL_LIBRARY_TABLES`.
 */
export const GOAL_LIBRARY_READ_SOURCES: Record<GoalLibraryKind, string> = {
  personal: 'personal_goal_catalogue',
  nutrition: 'nutrition_goal_catalogue',
};

/** What `status` may hold. Mirrored by `chk_<prefix>_status` (migration 206). */
export const GOAL_STATUSES = ['active', 'deleted'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/**
 * #1034 §1 — which kinds carry a **target** (`target_value` + `target_unit`,
 * migration 218). Exactly one does.
 *
 * It is a declaration rather than a branch on the kind in each router because
 * the two catalogues are served by one factory: the list's projection, the
 * create and the update all ask this, so a kind cannot have the pair in one
 * statement and not in the next — and `nutrition_goals` has no such columns, so
 * a router that projected them anyway would answer ER_BAD_FIELD_ERROR, which the
 * global handler turns into a bare 500 (#966).
 *
 * Making a second kind measurable therefore goes in **three** places: this list,
 * the two columns plus their CHECKs on that kind's table, and the admin's own
 * mirror (`MEASURABLE_GOAL_KINDS` in
 * `apps/admin/src/components/goalLibrary/goalProfile.ts`).
 */
export const MEASURABLE_GOAL_KINDS: readonly GoalLibraryKind[] = ['personal'];

export function isMeasurableGoalKind(kind: GoalLibraryKind): boolean {
  return MEASURABLE_GOAL_KINDS.includes(kind);
}

/**
 * #1623, #1722 — which kinds carry the **WebP** image pair (`image_url` +
 * `image_thumbnail_url`, migrations 282 and 293): a 1080 × 1080 master and a
 * 256 × 256 thumbnail the server makes from one original
 * (`api/src/api/nutrition-goal-image-storage.ts`, the Membership Plan's pipeline
 * one entity over). Both kinds have it: #1722 replaced the Personal Goal's
 * PNG-only implementation (#1035 stage 2) rather than keeping it beside this one.
 *
 * It is a declaration rather than a branch on the kind in each router because
 * one factory serves both: the list's projection, the single-row read and the
 * two image routes all ask this, so a kind cannot have the columns in one
 * statement and not in the next. The image **routes** are registered only for a
 * kind that has one. A new kind with an image goes in **three** places: this
 * list, the two columns on its table and the admin's mirror
 * (`WEBP_IMAGE_GOAL_KINDS` in `apps/admin/src/components/goalLibrary/goalProfile.ts`),
 * plus its folder in `GOAL_IMAGE_FOLDERS`.
 */
export const WEBP_IMAGE_GOAL_KINDS: readonly GoalLibraryKind[] = ['nutrition', 'personal'];

export function goalKindHasWebpImage(kind: GoalLibraryKind): boolean {
  return WEBP_IMAGE_GOAL_KINDS.includes(kind);
}

/**
 * #1623 / #1719 — which kinds carry a translated name and description
 * (`nutrition_goal_translations`, migration 282; `personal_goal_translations`,
 * migration 292). Both do; the Personal kind's seven System rows are translated
 * by that migration, replacing the label-key mechanism for the Admin. Mirrored
 * in the admin's `TRANSLATED_GOAL_KINDS`.
 */
export const TRANSLATED_GOAL_KINDS: readonly GoalLibraryKind[] = ['nutrition', 'personal'];

export function goalKindIsTranslated(kind: GoalLibraryKind): boolean {
  return TRANSLATED_GOAL_KINDS.includes(kind);
}

/**
 * #1181 — which kinds a gym **configures** rather than only reads: a per-gym
 * availability state (`gym_personal_goals`, migration 236; Activate /
 * Deactivate) and a Duplicate that copies any visible goal, a System one
 * included, into a new gym-owned row. Exactly one does, for the reason exactly
 * one is measurable and exactly one has an image: the ticket is about Personal
 * Goals and Nutrition Goals are deliberately untouched, so the factory asks
 * this once and registers the three routes — and projects `gym_status` — only
 * for a kind that has them, never a route that writes nowhere.
 *
 * Giving a second kind the pair therefore goes in **three** places: this list,
 * a per-gym configuration table of its own (there is no `kind` column to share
 * one, by migration 206's design), and the admin's mirror
 * (`GYM_CONFIGURABLE_GOAL_KINDS` in `apps/admin/src/components/goalLibrary/goalProfile.ts`).
 */
export const GYM_CONFIGURABLE_GOAL_KINDS: readonly GoalLibraryKind[] = ['personal'];

export function goalKindIsGymConfigurable(kind: GoalLibraryKind): boolean {
  return GYM_CONFIGURABLE_GOAL_KINDS.includes(kind);
}

/**
 * #4088 — which kinds a gym sees **only its own rows** of. A Personal Goal shown
 * in a gym, or offered for assignment to its members, is a goal that gym owns:
 * a System (Base) goal reaches it only as the copy the Import System Personal
 * Goals action creates. Nutrition Goals keep the shared-catalogue rule
 * (`gym_id IS NULL OR gym_id = ?`). An existing assignment to a System goal is
 * still read through its own join (`assignedGoalIdSql()`), so it keeps working.
 */
export const GYM_OWNED_ONLY_GOAL_KINDS: readonly GoalLibraryKind[] = ['personal'];

/** The gym-facing visibility predicate of a catalogue row, binding one gym id. */
export function gymFacingGoalScopeSql(kind: GoalLibraryKind, alias: string): string {
  return GYM_OWNED_ONLY_GOAL_KINDS.includes(kind)
    ? `${alias}.gym_id = ?`
    : `(${alias}.gym_id IS NULL OR ${alias}.gym_id = ?)`;
}

/**
 * #4088 — a gym's Personal Goal may be deleted only while no member of the gym
 * holds an assignment to it. Counts the distinct live members with a
 * non-deleted assignment, whatever its progress status. Binds goal id, gym id.
 */
export const PERSONAL_GOAL_ASSIGNED_MEMBERS_SQL = `SELECT COUNT(DISTINCT mpg.member_id) AS assigned
  FROM member_personal_goals mpg
  JOIN members m ON m.id = mpg.member_id AND m.deleted_at IS NULL
  WHERE mpg.personal_goal_id = ? AND mpg.gym_id = ? AND mpg.deleted_at IS NULL`;

/** What `gym_personal_goals.status` may hold. Mirrored by `chk_gpg_status` (migration 236). */
export const GYM_GOAL_STATUSES = ['active', 'inactive'] as const;
export type GymGoalStatus = (typeof GYM_GOAL_STATUSES)[number];

/**
 * A gym's availability state for one Personal Goal, as SQL: the gym's own row
 * when it has written one and **`active` when it has not** — a System goal
 * Cordel adds later is available everywhere without a writer visiting every
 * gym, which is the ticket's "no explicit configuration must not silently
 * become unavailable". It is a correlated subquery rather than a JOIN so every
 * reader — the catalogue list, the single-row read, both assignment paths and
 * the member's `/available` — spells the rule once and binds one `?` (the gym)
 * where the expression sits.
 */
export function gymGoalStatusSql(goalAlias: string): string {
  return `COALESCE((SELECT gpg.status FROM gym_personal_goals gpg
    WHERE ${assignedGoalIdSql('gpg')} = ${goalAlias}.id AND gpg.gym_id = ?), 'active')`;
}

/**
 * #1849 stage 2e — the catalogue id a `member_personal_goals` / `gym_personal_goals`
 * row refers to: its System goal (`base_personal_goal_id`) when it has one, else
 * the gym-owned goal (`personal_goal_id`). Every reader goes through this, so
 * stage 2f can clear `personal_goal_id` on System-goal rows without touching them.
 */
export function assignedGoalIdSql(alias: string): string {
  return `COALESCE(${alias}.base_personal_goal_id, ${alias}.personal_goal_id)`;
}

/**
 * The System rows migration 206 seeds, in display order.
 *
 * The slugs are the ones the Nutrition Plan routers already validate a plan
 * goal's `item_name` against, partitioned between the two concepts — so a later
 * ticket can link a plan's goal to its catalogue row without renaming anything —
 * plus `fasting`, which this ticket adds (§4). Nothing reads them that way yet:
 * assigning goals to plans or members is out of scope.
 *
 * A slug is a **System** row's label handle and only a System row's
 * (`chk_<prefix>_slug_system_only`): the admin resolves
 * `goal_library.<kind>_goal_<slug>` for it and falls back to the row's own
 * `name`, which is the CLAUDE.md rule for a fixed seeded catalogue. A gym's own
 * goal carries no slug and is shown under the single name its staff typed.
 */
export const SYSTEM_PERSONAL_GOALS = [
  { slug: 'weight_loss', name: 'Weight Loss' },
  { slug: 'weight_gain', name: 'Weight Gain' },
  { slug: 'muscle_gain', name: 'Muscle Gain' },
  { slug: 'maintenance', name: 'Maintenance' },
  { slug: 'performance', name: 'Performance' },
  { slug: 'recovery', name: 'Recovery' },
  { slug: 'energy', name: 'Energy' },
] as const;

/**
 * #1034 §2 — the target migration 218 seeds onto each System **Personal** Goal,
 * keyed by slug. A slug absent from the map deliberately has none: Performance,
 * Recovery and Energy carry no magnitude or unit that follows from what they
 * represent, and a number invented for them would be the "same generic target"
 * §2 forbids wearing a different value (§13 requires a unit only "for measurable
 * goals", which is the same concession). `—` is a legitimate target, and a gym
 * may set one on its own copy of the goal or per assignment.
 *
 * It mirrors `SEED_TARGETS` in that migration — the migration is plain JS and
 * cannot import this module — and `goal-library-domain.unit.test.ts` asserts the
 * two agree, so a default changed in one place fails the build rather than
 * drifting.
 */
export const SYSTEM_PERSONAL_GOAL_TARGETS: Record<string, { value: number; unit: string }> = {
  weight_loss: { value: 3, unit: 'kg' },
  weight_gain: { value: 3, unit: 'kg' },
  muscle_gain: { value: 2, unit: 'kg' },
  maintenance: { value: 0, unit: 'kg' },
};

export const SYSTEM_NUTRITION_GOALS = [
  { slug: 'calories', name: 'Calories' },
  { slug: 'protein', name: 'Protein' },
  { slug: 'carbohydrates', name: 'Carbohydrates' },
  { slug: 'fats', name: 'Fats' },
  { slug: 'fiber', name: 'Fiber' },
  { slug: 'water', name: 'Water' },
  { slug: 'fasting', name: 'Fasting' },
] as const;

export const SYSTEM_GOALS: Record<GoalLibraryKind, readonly { slug: string; name: string }[]> = {
  personal: SYSTEM_PERSONAL_GOALS,
  nutrition: SYSTEM_NUTRITION_GOALS,
};

export function isGoalLibraryKind(value: unknown): value is GoalLibraryKind {
  return typeof value === 'string' && (GOAL_LIBRARY_KINDS as readonly string[]).includes(value);
}

/** `name` is VARCHAR(255) (migration 206). */
export const GOAL_NAME_MAX_LENGTH = 255;

/**
 * The value to store for a submitted `name`, or an error.
 *
 * `undefined` means the request did not mention the field, which is what lets a
 * `PUT` stay a partial update; an empty or whitespace-only string is an error
 * rather than a clear, because the column is NOT NULL and a goal with no name is
 * a row nothing can render.
 */
export function normalizeGoalName(
  input: unknown,
  { required }: { required: boolean },
): { value: string | undefined } | { error: string } {
  if (input === undefined || input === null) {
    return required ? { error: 'name is required' } : { value: undefined };
  }
  if (typeof input !== 'string') return { error: 'name must be a string' };
  const trimmed = input.trim();
  if (trimmed.length === 0) return { error: 'name is required' };
  if (trimmed.length > GOAL_NAME_MAX_LENGTH) {
    return { error: `name must be at most ${GOAL_NAME_MAX_LENGTH} characters` };
  }
  return { value: trimmed };
}

/**
 * The search predicate the two list endpoints share. Translated names are matched
 * too for a translated kind (#1623/#1719, `searchTranslations`).
 */
export function buildGoalListWhere(
  search: unknown,
  base: string[],
  baseParams: unknown[] = [],
  { searchTranslations = false, translationKind = 'nutrition' }: { searchTranslations?: boolean; translationKind?: TranslatedGoalKind } = {},
): { where: string; params: unknown[] } {
  const term = typeof search === 'string' ? search.trim() : '';
  const where = [...base];
  const params = [...baseParams];
  if (term) {
    if (searchTranslations) {
      // #1623 — the base name, the slug **or any** stored translated name, so a
      // search in one language finds the goal whatever language the screen is in.
      const t = translationKind === 'base_nutrition'
        ? { table: 'base_nutrition_goal_translations', fk: 'base_nutrition_goal_id' }
        : translationKind === 'base_personal'
        ? { table: 'base_personal_goal_translations', fk: 'base_personal_goal_id' }
        : translationKind === 'personal'
        ? { table: 'personal_goal_translation_catalogue', fk: 'personal_goal_id' }
        : { table: 'nutrition_goal_translation_catalogue', fk: 'nutrition_goal_id' };
      where.push(`(g.name LIKE ? OR g.slug LIKE ? OR EXISTS (
        SELECT 1 FROM ${t.table} ngts
         WHERE ngts.${t.fk} = g.id AND ngts.name LIKE ?))`);
      params.push(`%${term}%`, `%${term}%`, `%${term}%`);
    } else {
      where.push('(g.name LIKE ? OR g.slug LIKE ?)');
      params.push(`%${term}%`, `%${term}%`);
    }
  }
  return { where: where.join(' AND '), params };
}
