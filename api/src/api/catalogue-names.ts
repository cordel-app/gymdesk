/**
 * #4386 — the I/O half of `domain/catalogueNames.ts`: reads the gym's Products and Membership Plans
 * with their translations, and localizes a read-only response's Plan and Product names in the
 * viewer's language (the request's locale: the Admin's profile language, the Members App's route
 * language, which follows the member's own preference). Since #4392 it also names a Professional
 * Service, for the routes that ask for the `service` kind.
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
import { planFallbackName } from '../domain/planDisplayName';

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
    // #4362 stage 2: a plan with no English name is reported by every reader under its fallback
    // name (`planNameSql()`), so that string is the key its localized name is found by.
    // #4397 stage 2: a Product with no English name likewise (`productNameSql()`).
    if (kind === 'plan' || kind === 'product') {
      for (const e of byId.values()) e.base = planFallbackName(e.base, e.translations) ?? '';
    }
  };
  if (kinds.includes('product')) await read('product', 'products', 'product_translations', 'product_id');
  if (kinds.includes('plan')) await read('plan', 'membership_plans', 'membership_plan_translations', 'membership_plan_id');
  if (kinds.includes('service')) {
    await read('service', 'professional_services', 'professional_service_translations', 'professional_service_id');
  }
  return entries;
}

/** Plans and Products; a Professional Service is localized only where a route asks (#4392). */
const DEFAULT_KINDS: readonly CatalogueNameKind[] = ['product', 'plan'];

type LocalizeOptions = {
  kinds?: readonly CatalogueNameKind[];
  fields?: readonly string[];
  /**
   * Refusals whose body still names a catalogue entry to the viewer (#4392: the schedule's
   * `409 balance_shortfall` lists each service it is short of). Any other 4xx/5xx is sent as is.
   */
  alsoStatuses?: readonly number[];
};

/** `body` with its Plan and Product names in `locale`. */
export async function localizeCatalogueNamesForGym<T>(
  gymId: string, body: T, locale: string | null | undefined,
  opts: { kinds?: readonly CatalogueNameKind[]; fields?: readonly string[] } = {},
): Promise<T> {
  const kinds = opts.kinds ?? DEFAULT_KINDS;
  if (!locale) return body;
  const map = catalogueNameMap(await loadEntries(gymId, kinds), {
    locale, baseLocale: BASE_LOCALE, localeOrder: SUPPORTED_LOCALES, kinds,
  });
  return localizeCatalogueNamesInPayload(body, map, opts.fields);
}

/** Route middleware: the handler's JSON body, with its Plan and Product names localized. */
export function localizeCatalogueNames(opts: LocalizeOptions = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const gymId = (req as any).tenantCtx?.gymId as string | undefined;
    if (!gymId) return next();
    const locale = getRequestLocale(req);
    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
      if ((res.statusCode >= 400 && !opts.alsoStatuses?.includes(res.statusCode)) || body == null) return send(body);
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
