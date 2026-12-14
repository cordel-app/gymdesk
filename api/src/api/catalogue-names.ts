/**
 * #4386 — the I/O half of `domain/catalogueNames.ts`: reads the gym's Products and Membership Plans
 * with their translations, and localizes a read-only response's Plan and Product names in the
 * viewer's language (the request's locale: the Admin's profile language, the Members App's route
 * language, which follows the member's own preference).
 *
 * `localizeCatalogueNames()` is a route middleware: it wraps `res.json` so the handler's body is
 * localized after it is built, and a failure to read the names sends the body unchanged.
 * Read routes only — never a write, and never an edit surface's own entity name, which the
 * editor submits back (pass `kinds` to leave it alone).
 */
import type { NextFunction, Request, Response } from 'express';
import { db } from '../infra/db';
import { BASE_LOCALE, SUPPORTED_LOCALES, getRequestLocale } from '../infra/locale';
import {
  catalogueNameMap, localizeCatalogueNamesInPayload,
  type CatalogueNameEntry, type CatalogueNameKind,
} from '../domain/catalogueNames';

async function loadEntries(gymId: string, kinds: readonly CatalogueNameKind[]): Promise<CatalogueNameEntry[]> {
  const entries: CatalogueNameEntry[] = [];
  const read = async (kind: CatalogueNameKind, table: string, tTable: string, fk: string) => {
    const { rows } = await db.query<any>(
      `SELECT e.id, e.name, t.locale, t.name AS t_name
         FROM ${table} e LEFT JOIN ${tTable} t ON t.${fk} = e.id
        WHERE e.gym_id = ?
        ORDER BY e.deleted_at IS NOT NULL, e.id`,
      [gymId]);
    const byId = new Map<number, CatalogueNameEntry>();
    for (const r of rows) {
      let e = byId.get(Number(r.id));
      if (!e) {
        e = { kind, base: String(r.name ?? ''), translations: {} };
        byId.set(Number(r.id), e);
        entries.push(e);
      }
      if (r.locale) (e.translations as Record<string, string>)[r.locale] = r.t_name;
    }
  };
  if (kinds.includes('product')) await read('product', 'products', 'product_translations', 'product_id');
  if (kinds.includes('plan')) await read('plan', 'membership_plans', 'membership_plan_translations', 'membership_plan_id');
  return entries;
}

/** `body` with its Plan and Product names in `locale`. */
export async function localizeCatalogueNamesForGym<T>(
  gymId: string, body: T, locale: string | null | undefined,
  opts: { kinds?: readonly CatalogueNameKind[]; fields?: readonly string[] } = {},
): Promise<T> {
  const kinds = opts.kinds ?? ['product', 'plan'];
  if (!locale) return body;
  const map = catalogueNameMap(await loadEntries(gymId, kinds), {
    locale, baseLocale: BASE_LOCALE, localeOrder: SUPPORTED_LOCALES, kinds,
  });
  return localizeCatalogueNamesInPayload(body, map, opts.fields);
}

/** Route middleware: the handler's JSON body, with its Plan and Product names localized. */
export function localizeCatalogueNames(opts: { kinds?: readonly CatalogueNameKind[]; fields?: readonly string[] } = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const gymId = (req as any).tenantCtx?.gymId as string | undefined;
    if (!gymId) return next();
    const locale = getRequestLocale(req);
    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode >= 400 || body == null) return send(body);
      localizeCatalogueNamesForGym(gymId, body, locale, opts)
        .then((localized) => send(localized))
        .catch((err) => {
          console.error('[catalogue-names] localization failed', err);
          send(body);
        });
      return res;
    }) as Response['json'];
    next();
  };
}
