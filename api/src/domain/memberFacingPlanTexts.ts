import { TRANSLATABLE_LOCALES } from '../infra/locale';

/**
 * How the Members App reads an assigned plan's translated name, description and
 * Member Notes (#4011 stage 4, shared with Assigned Nutrition Plans by #4014
 * stage 3): the member's language, else English (the plan's own column, which
 * the SQL's `display_*` projection already falls back to), else the first
 * translation stored. One rule for every assigned plan a member reads.
 */

/**
 * The first non-blank value of `map` in the configured locale order, or null:
 * the third step of the member-facing fallback, after the member's language and
 * English (the base column), which the SQL already took.
 */
export function firstAvailableTranslation(
  map: unknown,
  field: string,
): string | null {
  let value = map;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== 'object') return null;
  const byLocale = value as Record<string, unknown>;
  for (const locale of TRANSLATABLE_LOCALES) {
    const entry = byLocale[locale];
    const text = field === '' ? entry : (entry as Record<string, unknown> | null | undefined)?.[field];
    if (typeof text === 'string' && text.trim() !== '') return text;
  }
  return null;
}

const shown = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/**
 * An assigned plan row as the Members App reads it: its `name`, `description`
 * and `member_notes` are the localized values, and the edit-only maps
 * (`translations`, `description_translations`, `member_notes_translations`) and
 * `display_*` fields are dropped. A read-only consumer surface takes the
 * localized value under the field's own name.
 */
export function localizePlanTextsForMember<T extends Record<string, any>>(plan: T): T {
  if (!plan) return plan;
  const {
    display_name, display_description, display_member_notes,
    translations, description_translations, member_notes_translations,
    ...rest
  } = plan;
  return {
    ...rest,
    name: shown(display_name) ?? shown(rest.name) ?? firstAvailableTranslation(translations, '') ?? rest.name,
    description: shown(display_description)
      ?? firstAvailableTranslation(description_translations, 'description'),
    member_notes: shown(display_member_notes)
      ?? firstAvailableTranslation(member_notes_translations, 'member_notes'),
  } as unknown as T;
}
