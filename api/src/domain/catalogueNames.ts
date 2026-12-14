/**
 * #4386 — the one rule a read-only surface names a Product or a Membership Plan by, in the
 * viewer's language. Pure: `api/catalogue-names.ts` gathers the gym's names in every language
 * and applies this to a response body.
 *
 * Plan and Product names reach these surfaces through many shapes — a snapshot's `item_name`, a
 * purchase's `product_name`, an engine line's label, a summary's `name` — and several of them
 * are matched to each other by that very string (a summary item to its initial-payment line, a
 * contracted item to its summary group). So the localization is applied to the finished response,
 * by base name: every occurrence of one base name under a name field becomes the same localized
 * name, which keeps those matches intact. The stored names (a line's `item_name`, a snapshot's
 * `product_name`) are never rewritten.
 *
 * Each name resolves through #4176's order (`documentLineName()`): the viewer's language, then
 * English, then the first other language holding a name. The row's own base name is its
 * base-locale value.
 */
import { documentLineName } from './documentLineNames';

/**
 * `service` (#4392) is a Professional Service: the Admin's Member → Professional Services view
 * names one by the same rule. It is never a default kind — a route asks for it.
 */
export type CatalogueNameKind = 'product' | 'plan' | 'service';

/** One catalogue entry: its base name and its name in every other language. */
export interface CatalogueNameEntry {
  kind: CatalogueNameKind;
  base: string;
  translations: Readonly<Record<string, string | null | undefined>>;
}

/** The fields a name is written under on these surfaces. */
export const CATALOGUE_NAME_FIELDS = ['name', 'item_name', 'product_name', 'plan_name'] as const;

export interface LocalizePayloadOptions {
  locale: string | null | undefined;
  baseLocale: string;
  localeOrder: readonly string[];
  /** Which kinds to localize (an edit surface keeps its own entity's base name). */
  kinds: readonly CatalogueNameKind[];
  /** The fields to rewrite; defaults to every name field. */
  fields?: readonly string[];
}

/** Base name → localized name, for the kinds asked. A name no entry localizes is absent. */
export function catalogueNameMap(
  entries: readonly CatalogueNameEntry[], opts: Omit<LocalizePayloadOptions, 'fields'>,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!opts.locale) return map;
  for (const e of entries) {
    if (!opts.kinds.includes(e.kind) || !e.base.trim() || map.has(e.base)) continue;
    const names = { ...e.translations, [opts.baseLocale]: e.base };
    const shown = documentLineName(names, opts.locale, opts.localeOrder);
    if (shown && shown !== e.base) map.set(e.base, shown);
  }
  return map;
}

/**
 * A copy of `payload` with every name field whose value is a catalogue base name replaced by its
 * localized name. A `translations` map is left as it is (it is the editor's data).
 */
export function localizeCatalogueNamesInPayload<T>(
  payload: T, map: ReadonlyMap<string, string>, fields: readonly string[] = CATALOGUE_NAME_FIELDS,
): T {
  if (map.size === 0) return payload;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'translations') out[k] = val;
      else if (typeof val === 'string' && fields.includes(k)) out[k] = map.get(val) ?? val;
      else out[k] = walk(val);
    }
    return out;
  };
  return walk(payload) as T;
}
