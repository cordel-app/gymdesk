/**
 * #4176 — the language a billing document (Receipt, Simplified Invoice, Full Invoice) names one
 * Plan or Product line in. Plan and Product names are multilingual fields with no separate
 * "original language": each line is resolved on its own, in this order —
 *
 *   1. the document's language (the member's `preferred_locale`, `invoiceLanguage()`),
 *   2. English,
 *   3. the first other language that holds a name, in the deployment's locale order.
 *
 * A blank value counts as missing. `null` when the line holds no name in any language, so the
 * caller keeps the name the line was written with.
 *
 * Pure.
 */
export type LocalizedNames = Readonly<Record<string, string | null | undefined>>;

export const DOCUMENT_NAME_FALLBACK_LOCALE = 'en';

export function documentLineName(
  names: LocalizedNames, preferred: string | null | undefined, localeOrder: readonly string[],
): string | null {
  const usable = (locale: string | null | undefined): string | null => {
    if (!locale) return null;
    const v = names[locale];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const first = usable(preferred) ?? usable(DOCUMENT_NAME_FALLBACK_LOCALE);
  if (first) return first;
  const ordered = [...localeOrder, ...Object.keys(names).filter((l) => !localeOrder.includes(l)).sort()];
  for (const l of ordered) {
    const v = usable(l);
    if (v) return v;
  }
  return null;
}
