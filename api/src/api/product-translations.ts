import { db } from '../infra/db';
import { currentRequestLocale } from '../infra/requestChannel';
import { TRANSLATABLE_LOCALES, isSupportedLocale } from '../infra/locale';
import { localeLiteral } from '../domain/nameTranslations';
import { parsePsTranslations, type BasePsTranslations } from '../domain/baseProfessionalServices';

/**
 * #2254 — the one reader/writer of `product_translations` (a gym's Product) and
 * `base_product_translations` (a Cordel template), the Professional Services
 * mechanism (#2110) one catalogue over. `name` / `description` on the row stay
 * the base-locale (English) value and the fallback; a locale with no (or a
 * blank) row falls back to it. Two junctions, never shared: a template's
 * translations and a gym's are separate rows.
 *
 * #3983: a Membership Plan's Name and Description (`membership_plan_translations`,
 * migration 538) are the same shape and go through this module as kind `plan`.
 *
 * #4062: an Activity's Name and Description (`activity_type_translations`) and a
 * Calendar Event's Name and Description (`calendar_event_translations`, migration
 * 550) are kinds `activity` and `calendar_event`. A Calendar Event's base name is
 * its `title` column, so that kind reads and reports the title
 * (`display_title`); the junction's `name` column translates it.
 *
 * #4395: a Space's Name and Description (`space_translations`, migration 567)
 * are kind `space`, written from `parseSpaceTranslations()`, whose Name may be
 * absent where a language carries only a Description.
 */
type Tx = { query: (sql: string, params?: any[]) => Promise<any> };
export type ProductTranslationKind = 'product' | 'base' | 'plan' | 'activity' | 'calendar_event' | 'space';

/** `nameField` is the row's base name column (`name` unless stated); its localized value is `display_<nameField>`. */
const TABLES: Record<ProductTranslationKind, { table: string; fk: string; nameField?: 'title' }> = {
  product: { table: 'product_translations', fk: 'product_id' },
  base: { table: 'base_product_translations', fk: 'base_product_id' },
  plan: { table: 'membership_plan_translations', fk: 'membership_plan_id' },
  activity: { table: 'activity_type_translations', fk: 'activity_type_id' },
  calendar_event: { table: 'calendar_event_translations', fk: 'calendar_event_id', nameField: 'title' },
  // #4395: a Space's Name and Description (migration 567); its junction's `name` may be NULL.
  space: { table: 'space_translations', fk: 'space_id' },
};

/**
 * #4062: a SQL expression for a row's name or description in `locale`, falling
 * back to `fallback` (the row's base column) when that locale has no row or a
 * blank value — for the read-only consumer surfaces that report the localized
 * value under the field's own name (the Calendar, the Members App schedule).
 * The base locale collapses to `fallback` itself. The locale is interpolated
 * only as an element of the configured list (`localeLiteral()`).
 */
export function localizedTranslationSql(
  kind: ProductTranslationKind, column: 'name' | 'description', idExpr: string, locale: string | null | undefined, fallback: string,
): string {
  const literal = locale && isSupportedLocale(locale) ? localeLiteral(locale) : null;
  if (!literal) return fallback;
  const { table, fk } = TABLES[kind];
  return `COALESCE((SELECT NULLIF(lt.${column}, '') FROM ${table} lt WHERE lt.${fk} = ${idExpr} AND lt.locale = ${literal}), ${fallback})`;
}

/** The table and FK column of one kind, for a SQL subquery (a search, a localized join). */
export function translationTable(kind: ProductTranslationKind): { table: string; fk: string } {
  const { table, fk } = TABLES[kind];
  return { table, fk };
}

/** A Product may leave a locale out; judged like a gym's own Professional Service. */
export function parseProductTranslations(value: unknown) {
  return parsePsTranslations(value, { requireAll: false });
}

export async function attachProductTranslations<R extends { id: number; description: string | null }>(
  kind: ProductTranslationKind, rows: R[], locale: string,
) {
  if (rows.length === 0) return [];
  const { table, fk, nameField = 'name' } = TABLES[kind];
  const { rows: tr } = await db.query<any>(
    `SELECT ${fk} AS id, locale, name, description FROM ${table} WHERE ${fk} IN (${rows.map(() => '?').join(',')})`,
    rows.map((r) => r.id),
  );
  const byId = new Map<number, BasePsTranslations>();
  for (const t of tr) {
    const m = byId.get(t.id) ?? {};
    m[t.locale] = { name: t.name, description: t.description };
    byId.set(t.id, m);
  }
  return rows.map((r) => {
    const translations = byId.get(r.id) ?? {};
    const shown = translations[locale];
    return {
      ...r,
      translations,
      [`display_${nameField}`]: shown?.name || (r as Record<string, unknown>)[nameField],
      display_description: shown?.description || r.description,
    } as R & { translations: BasePsTranslations; display_name?: string; display_title?: string; display_description: string | null };
  });
}

/** Upserts the locales given; `cleared` lists locales the caller blanked, which lose their row. */
export async function writeProductTranslations(
  kind: ProductTranslationKind, tx: Tx, id: number | string,
  t: Record<string, { name: string | null; description: string | null }>, cleared: string[] = [],
) {
  const { table, fk } = TABLES[kind];
  for (const [locale, v] of Object.entries(t)) {
    await tx.query(
      `INSERT INTO ${table} (${fk}, locale, name, description) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), modified_at = UTC_TIMESTAMP()`,
      [id, locale, v.name, v.description],
    );
  }
  if (cleared.length > 0) {
    await tx.query(
      `DELETE FROM ${table} WHERE ${fk} = ? AND locale IN (${cleared.map(() => '?').join(',')})`,
      [id, ...cleared],
    );
  }
}

/** The locales a request blanked out (present in the body, absent from the parsed value). */
export function clearedLocales(body: unknown, parsed: Record<string, unknown>): string[] {
  return Object.keys((body ?? {}) as object).filter((l) => !(l in parsed));
}

/** Copies a template's translations onto a gym Product (Import) or a Product's onto its copy (Duplicate). */
export async function copyProductTranslations(
  from: ProductTranslationKind, to: 'product' | 'plan' | 'activity' | 'space', tx: Tx, fromId: number | string, toId: number | string, replace = false,
) {
  const src = TABLES[from];
  const dst = TABLES[to];
  if (replace) await tx.query(`DELETE FROM ${dst.table} WHERE ${dst.fk} = ?`, [toId]);
  await tx.query(
    `INSERT IGNORE INTO ${dst.table} (${dst.fk}, locale, name, description)
     SELECT ?, locale, name, description FROM ${src.table} WHERE ${src.fk} = ?`,
    [toId, fromId],
  );
}

/**
 * #3983: the Assigned Plan reads carry the Plan's name as `plan_name`, a read-only
 * consumer surface, so the localized value takes the field's own name there (the
 * translated-data convention). The base name stays when the request's locale is the
 * base one or the Plan has no translation for it. One query for all the rows.
 */
export async function localizePlanNames<R extends { membership_plan_id?: unknown; plan_name?: string | null }>(
  rows: R[], locale: string | null = currentRequestLocale(),
): Promise<R[]> {
  if (!locale || !(TRANSLATABLE_LOCALES as string[]).includes(locale)) return rows;
  const ids = [...new Set(rows.map((r) => Number(r.membership_plan_id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return rows;
  const { rows: tr } = await db.query<{ id: number; name: string }>(
    `SELECT membership_plan_id AS id, name FROM membership_plan_translations
      WHERE locale = ? AND membership_plan_id IN (${ids.map(() => '?').join(',')})`,
    [locale, ...ids],
  );
  const byId = new Map(tr.filter((t) => t.name?.trim()).map((t) => [Number(t.id), t.name]));
  return rows.map((r) => {
    const name = byId.get(Number(r.membership_plan_id));
    return name ? { ...r, plan_name: name } : r;
  });
}

/**
 * #4062: a read-only consumer surface that carries an Activity's name beside
 * another entity (a Calendar occurrence's `class_type_name`, a Members App
 * schedule row's activity name) reports it in the request's language under
 * that field's own name, the base name staying when the locale is the base one
 * or the Activity has no translation for it. One query for all the rows.
 */
export async function localizeActivityNames<R extends Record<string, any>>(
  rows: R[], idField: keyof R & string, nameField: keyof R & string, locale: string | null = currentRequestLocale(),
): Promise<R[]> {
  if (!locale || !(TRANSLATABLE_LOCALES as string[]).includes(locale)) return rows;
  const ids = [...new Set(rows.map((r) => Number(r[idField])).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return rows;
  const { rows: tr } = await db.query<{ id: number; name: string }>(
    `SELECT activity_type_id AS id, name FROM activity_type_translations
      WHERE locale = ? AND activity_type_id IN (${ids.map(() => '?').join(',')})`,
    [locale, ...ids],
  );
  const byId = new Map(tr.filter((t) => t.name?.trim()).map((t) => [Number(t.id), t.name]));
  return rows.map((r) => {
    const name = byId.get(Number(r[idField]));
    return name ? { ...r, [nameField]: name } : r;
  });
}
