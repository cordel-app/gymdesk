import { SupportedLocale, TRANSLATABLE_LOCALES, isSupportedLocale, BASE_LOCALE } from '../infra/locale';
import { localeLiteral, TranslationQueryRunner } from './nameTranslations';
import { DESCRIPTION_MAX } from './exerciseDescriptionTranslations';

/**
 * The description half of a translated entity (#3604 stage 4 extracted it from
 * stage 2's Workout Template module so assigned Workouts share it).
 *
 * The entity's own `description` column is the base-locale value and the
 * fallback; every other locale is a row of a `(entity_id, locale, description)`
 * junction. A blank translated value falls back to the base one, a write that
 * omits `description_translations` leaves the rows alone and `{}` clears them,
 * and the wire shape is `{ locale: { description } }` — #1419's rules for
 * exercises. Each entity supplies its table and FK column, as
 * `nameTranslations.ts` does for names.
 */
export interface DescriptionTranslationConfig {
  table: string;
  entityColumn: string;
  /** A short alias unique to this entity's subqueries. */
  subqueryAlias: string;
}

export const DESCRIPTION_TRANSLATION_MAX = DESCRIPTION_MAX;

export interface DescriptionTranslation {
  description: string;
}

/** The description in `locale`, falling back to the base one (no `AS`). */
export function translatedDescriptionSql(cfg: DescriptionTranslationConfig, alias: string, locale: SupportedLocale): string {
  const literal = localeLiteral(locale);
  if (!literal) return `${alias}.description`;
  const t = cfg.subqueryAlias;
  return `COALESCE((SELECT NULLIF(${t}.description, '') FROM ${cfg.table} ${t}
            WHERE ${t}.${cfg.entityColumn} = ${alias}.id AND ${t}.locale = ${literal}), ${alias}.description)`;
}

/** `{ locale: { description } }`, `NULL` when there are none (no `AS`). */
export function descriptionTranslationsAggregateSql(cfg: DescriptionTranslationConfig, alias: string): string {
  const t = `${cfg.subqueryAlias}_all`;
  return `(SELECT JSON_OBJECTAGG(${t}.locale, JSON_OBJECT('description', ${t}.description))
            FROM ${cfg.table} ${t} WHERE ${t}.${cfg.entityColumn} = ${alias}.id)`;
}

/** The aggregate's `NULL`-for-none as the `{}` the API contract promises. */
export function normalizeDescriptionTranslationsField<T extends { description_translations?: unknown }>(row: T): T {
  if (row === null || row === undefined) return row;
  if (!('description_translations' in (row as object))) return row;
  let value: unknown = row.description_translations;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...row, description_translations: value };
  }
  return { ...row, description_translations: {} };
}

/** An object keyed by a supported, non-base locale whose values are `{ description? }`. */
export function validateDescriptionTranslationsPayload(value: unknown): { error: string } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'description_translations must be an object keyed by locale' };
  }
  for (const [locale, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isSupportedLocale(locale)) {
      return { error: `description_translations contains an unsupported locale: ${locale}` };
    }
    if (locale === BASE_LOCALE) {
      return { error: `description_translations must not contain the base locale '${BASE_LOCALE}' — use description` };
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `description_translations.${locale} must be an object` };
    }
    const { description } = entry as Record<string, unknown>;
    if (description !== undefined && description !== null && typeof description !== 'string') {
      return { error: `description_translations.${locale}.description must be a string` };
    }
    if (typeof description === 'string' && description.trim().length > DESCRIPTION_TRANSLATION_MAX) {
      return { error: `description_translations.${locale}.description must be ${DESCRIPTION_TRANSLATION_MAX} characters or fewer` };
    }
  }
  return null;
}

/** The accepted map, or `undefined` when the request does not mention the field (rows left alone). */
export function parseDescriptionTranslationsField(
  body: Record<string, unknown>,
): { descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>; error?: string } {
  if (!body || !('description_translations' in body)) return {};
  const value = body.description_translations;
  const invalid = validateDescriptionTranslationsPayload(value);
  if (invalid) return { error: invalid.error };
  return { descriptionTranslations: (value ?? {}) as Record<string, Partial<DescriptionTranslation>> };
}

/** Replace all description translations of one entity; a blank locale loses its row. */
export async function replaceDescriptionTranslationsFor(
  cfg: DescriptionTranslationConfig,
  runner: TranslationQueryRunner,
  entityId: number | string,
  translations: Record<string, Partial<DescriptionTranslation>>,
): Promise<void> {
  const byLocale = new Map<string, string>();
  for (const [locale, entry] of Object.entries(translations ?? {})) {
    const text = typeof entry?.description === 'string' ? entry.description.trim() : '';
    if (text) byLocale.set(locale.trim().toLowerCase(), text);
  }
  const kept = TRANSLATABLE_LOCALES.filter((l) => byLocale.has(l));
  if (kept.length === 0) {
    await runner.query(`DELETE FROM ${cfg.table} WHERE ${cfg.entityColumn} = ?`, [entityId]);
    return;
  }
  await runner.query(
    `DELETE FROM ${cfg.table} WHERE ${cfg.entityColumn} = ? AND locale NOT IN (${kept.map(() => '?').join(',')})`,
    [entityId, ...kept],
  );
  for (const locale of kept) {
    await runner.query(
      `INSERT INTO ${cfg.table} (${cfg.entityColumn}, locale, description) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE description = VALUES(description), modified_at = UTC_TIMESTAMP()`,
      [entityId, locale, byLocale.get(locale)!],
    );
  }
}

/**
 * Copy one entity's description translations onto another, possibly of another
 * entity (a Workout Template's onto the Workout assigned from it).
 */
export async function copyDescriptionTranslationsBetween(
  from: DescriptionTranslationConfig,
  to: DescriptionTranslationConfig,
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  await runner.query(
    `INSERT INTO ${to.table} (${to.entityColumn}, locale, description)
      SELECT ?, locale, description FROM ${from.table} WHERE ${from.entityColumn} = ?
      ON DUPLICATE KEY UPDATE description = VALUES(description), modified_at = UTC_TIMESTAMP()`,
    [targetId, sourceId],
  );
}
