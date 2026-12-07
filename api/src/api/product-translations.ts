import { db } from '../infra/db';
import { currentRequestLocale } from '../infra/requestChannel';
import { TRANSLATABLE_LOCALES } from '../infra/locale';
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
 */
type Tx = { query: (sql: string, params?: any[]) => Promise<any> };
export type ProductTranslationKind = 'product' | 'base' | 'plan';

const TABLES: Record<ProductTranslationKind, { table: string; fk: string }> = {
  product: { table: 'product_translations', fk: 'product_id' },
  base: { table: 'base_product_translations', fk: 'base_product_id' },
  plan: { table: 'membership_plan_translations', fk: 'membership_plan_id' },
};

/** A Product may leave a locale out; judged like a gym's own Professional Service. */
export function parseProductTranslations(value: unknown) {
  return parsePsTranslations(value, { requireAll: false });
}

export async function attachProductTranslations<R extends { id: number; name: string; description: string | null }>(
  kind: ProductTranslationKind, rows: R[], locale: string,
) {
  if (rows.length === 0) return [];
  const { table, fk } = TABLES[kind];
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
      display_name: shown?.name || r.name,
      display_description: shown?.description || r.description,
    };
  });
}

/** Upserts the locales given; `cleared` lists locales the caller blanked, which lose their row. */
export async function writeProductTranslations(
  kind: ProductTranslationKind, tx: Tx, id: number | string, t: BasePsTranslations, cleared: string[] = [],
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
export function clearedLocales(body: unknown, parsed: BasePsTranslations): string[] {
  return Object.keys((body ?? {}) as object).filter((l) => !(l in parsed));
}

/** Copies a template's translations onto a gym Product (Import) or a Product's onto its copy (Duplicate). */
export async function copyProductTranslations(
  from: ProductTranslationKind, to: 'product' | 'plan', tx: Tx, fromId: number | string, toId: number | string, replace = false,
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
