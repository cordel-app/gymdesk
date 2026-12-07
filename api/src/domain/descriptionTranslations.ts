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
  /**
   * #4011 stage 2: the translated text column, on the entity and on the
   * junction alike — `description` when omitted. A second long free-text field
   * of an entity (a Training Plan Template's `member_notes`) is this module
   * again with its own column, never a copy of it.
   */
  column?: string;
  /** The wire field carrying the map — `description_translations` when omitted. */
  field?: string;
}

const textColumn = (cfg?: DescriptionTranslationConfig): string => cfg?.column ?? 'description';
const wireField = (cfg?: DescriptionTranslationConfig): string => cfg?.field ?? 'description_translations';

export const DESCRIPTION_TRANSLATION_MAX = DESCRIPTION_MAX;

export interface DescriptionTranslation {
  description: string;
}

/** The description in `locale`, falling back to the base one (no `AS`). */
export function translatedDescriptionSql(cfg: DescriptionTranslationConfig, alias: string, locale: SupportedLocale): string {
  const col = textColumn(cfg);
  const literal = localeLiteral(locale);
  if (!literal) return `${alias}.${col}`;
  const t = cfg.subqueryAlias;
  return `COALESCE((SELECT NULLIF(${t}.${col}, '') FROM ${cfg.table} ${t}
            WHERE ${t}.${cfg.entityColumn} = ${alias}.id AND ${t}.locale = ${literal}), ${alias}.${col})`;
}

/** `{ locale: { description } }`, `NULL` when there are none (no `AS`). */
export function descriptionTranslationsAggregateSql(cfg: DescriptionTranslationConfig, alias: string): string {
  const t = `${cfg.subqueryAlias}_all`;
  const col = textColumn(cfg);
  return `(SELECT JSON_OBJECTAGG(${t}.locale, JSON_OBJECT('${col}', ${t}.${col}))
            FROM ${cfg.table} ${t} WHERE ${t}.${cfg.entityColumn} = ${alias}.id)`;
}

/** The aggregate's `NULL`-for-none as the `{}` the API contract promises. */
export function normalizeDescriptionTranslationsField<T>(row: T, cfg?: DescriptionTranslationConfig): T {
  if (row === null || row === undefined) return row;
  const field = wireField(cfg);
  if (!(field in (row as object))) return row;
  let value: unknown = (row as Record<string, unknown>)[field];
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...row, [field]: value };
  }
  return { ...row, [field]: {} };
}

/** An object keyed by a supported, non-base locale whose values are `{ description? }` (or the config's column). */
export function validateDescriptionTranslationsPayload(value: unknown, cfg?: DescriptionTranslationConfig): { error: string } | null {
  const field = wireField(cfg);
  const col = textColumn(cfg);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: `${field} must be an object keyed by locale` };
  }
  for (const [locale, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isSupportedLocale(locale)) {
      return { error: `${field} contains an unsupported locale: ${locale}` };
    }
    if (locale === BASE_LOCALE) {
      return { error: `${field} must not contain the base locale '${BASE_LOCALE}' — use ${col}` };
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `${field}.${locale} must be an object` };
    }
    const text = (entry as Record<string, unknown>)[col];
    if (text !== undefined && text !== null && typeof text !== 'string') {
      return { error: `${field}.${locale}.${col} must be a string` };
    }
    if (typeof text === 'string' && text.trim().length > DESCRIPTION_TRANSLATION_MAX) {
      return { error: `${field}.${locale}.${col} must be ${DESCRIPTION_TRANSLATION_MAX} characters or fewer` };
    }
  }
  return null;
}

/** The accepted map, or `undefined` when the request does not mention the field (rows left alone). */
export function parseDescriptionTranslationsField(
  body: Record<string, unknown>,
  cfg?: DescriptionTranslationConfig,
): { descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>; error?: string } {
  const field = wireField(cfg);
  if (!body || !(field in body)) return {};
  const value = body[field];
  const invalid = validateDescriptionTranslationsPayload(value, cfg);
  if (invalid) return { error: invalid.error };
  // Keyed by the config's column; typed as the description shape every caller already uses.
  return { descriptionTranslations: (value ?? {}) as Record<string, Partial<DescriptionTranslation>> };
}

/** Replace all description translations of one entity; a blank locale loses its row. */
export async function replaceDescriptionTranslationsFor(
  cfg: DescriptionTranslationConfig,
  runner: TranslationQueryRunner,
  entityId: number | string,
  translations: Record<string, Partial<DescriptionTranslation>>,
): Promise<void> {
  const col = textColumn(cfg);
  const byLocale = new Map<string, string>();
  for (const [locale, entry] of Object.entries(translations ?? {})) {
    const raw = (entry as Record<string, unknown> | null | undefined)?.[col];
    const text = typeof raw === 'string' ? raw.trim() : '';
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
      `INSERT INTO ${cfg.table} (${cfg.entityColumn}, locale, ${col}) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE ${col} = VALUES(${col}), modified_at = UTC_TIMESTAMP()`,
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
  const fromCol = textColumn(from);
  const toCol = textColumn(to);
  await runner.query(
    `INSERT INTO ${to.table} (${to.entityColumn}, locale, ${toCol})
      SELECT ?, locale, ${fromCol} FROM ${from.table} WHERE ${from.entityColumn} = ?
      ON DUPLICATE KEY UPDATE ${toCol} = VALUES(${toCol}), modified_at = UTC_TIMESTAMP()`,
    [targetId, sourceId],
  );
}
