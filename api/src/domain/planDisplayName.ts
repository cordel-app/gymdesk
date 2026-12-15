/**
 * #4362 stage 2 — the one rule a Membership Plan's Name and Description are shown by when the
 * base (English) column may be empty (the owner's Option A on #4397: a plan created in Spanish
 * keeps English empty, and no language's text is ever copied into another).
 *
 * The name a reader shows is resolved in this order, independently for Name and Description:
 *
 *   1. the viewer's language (applied afterwards, per request, by the localizers:
 *      `localizeCatalogueNames()`, `localizePlanNames()`, `localizeSnapshotPlanNames()` and the
 *      document line names),
 *   2. English, the entity's own column,
 *   3. the first translation that holds a value, in alphabetical order of its locale.
 *
 * Steps 2 and 3 are the plan's *fallback name*: `planFallbackName()` in JS and the SQL fragments
 * below, which every reader projects in place of the bare column, so a plan with no English name
 * is never shown blank and every reader shows the same string. The localizers key on that string.
 *
 * Pure. Nothing is stored: the base column and each translation stay exactly as written.
 */

export type PlanTranslatedValues = Readonly<Record<string, string | null | undefined>>;

const usable = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** English (`base`), else the first translation holding a value, by locale; `null` with none. */
export function planFallbackName(base: unknown, translations: PlanTranslatedValues): string | null {
  const own = usable(base);
  if (own) return own;
  for (const locale of Object.keys(translations).sort()) {
    const v = usable(translations[locale]);
    if (v) return v;
  }
  return null;
}

/**
 * The viewer's language, else `planFallbackName()`. `base` is the English column; a translation
 * row for the base locale never replaces it.
 */
export function planDisplayName(
  base: unknown, translations: PlanTranslatedValues, locale: string | null | undefined,
): string | null {
  return (locale ? usable(translations[locale]) : null) ?? planFallbackName(base, translations);
}

/** The `name` of each language of a `translations` payload, the shape `planFallbackName()` reads. */
export function translationNames(
  translations: Readonly<Record<string, { name?: string | null } | null | undefined>>,
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [locale, t] of Object.entries(translations)) out[locale] = t?.name ?? null;
  return out;
}

export type TranslatedField = 'name' | 'description';
type Field = TranslatedField;

/**
 * The fallback SQL for any catalogue entity whose base (English) column may be empty and whose
 * other languages live in a `(fk, locale)` translation junction: English, else the first
 * translation holding a value by locale. #4397 stage 2 reuses it for Products.
 */
export function translatedFallbackSql(alias: string, field: Field, tTable: string, fk: string, baseColumn: string = field): string {
  const empty = field === 'name' ? `''` : 'NULL';
  // A LEFT JOIN that matched no row reads NULL, never the empty name of a real row.
  return `IF(${alias}.id IS NULL, NULL, COALESCE(NULLIF(TRIM(${alias}.${baseColumn}), ''),
    (SELECT pdn_t.${field} FROM ${tTable} pdn_t
      WHERE pdn_t.${fk} = ${alias}.id AND TRIM(COALESCE(pdn_t.${field}, '')) <> ''
      ORDER BY pdn_t.locale LIMIT 1),
    ${empty}))`;
}

/** A Membership Plan's fallback name, for `membership_plans <alias>`: `''` for a plan with no name in any language, NULL with no row. */
export function planNameSql(alias = 'mp'): string {
  return translatedFallbackSql(alias, 'name', 'membership_plan_translations', 'membership_plan_id');
}

/** A Membership Plan's fallback description, for `membership_plans <alias>`; NULL when none. */
export function planDescriptionSql(alias = 'mp'): string {
  return translatedFallbackSql(alias, 'description', 'membership_plan_translations', 'membership_plan_id');
}

/** A plan snapshot's frozen fallback name (`plan_snapshots <alias>`, #3985); NULL when it froze none. */
export function snapshotPlanNameSql(alias = 's'): string {
  return `IF(${alias}.plan_name IS NULL, NULL, ${translatedFallbackSql(alias, 'name', 'plan_snapshot_translations', 'plan_snapshot_id', 'plan_name')})`;
}

/** A plan snapshot's frozen fallback description. */
export function snapshotPlanDescriptionSql(alias = 's'): string {
  return `IF(${alias}.plan_name IS NULL, NULL, ${translatedFallbackSql(alias, 'description', 'plan_snapshot_translations', 'plan_snapshot_id', 'plan_description')})`;
}
