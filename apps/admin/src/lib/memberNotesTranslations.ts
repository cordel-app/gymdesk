/**
 * #4011 stage 2: an entity's Member Notes in every language, as the Admin
 * edits them. Pure, and the description rules of `workoutTemplateTranslations.ts`
 * (#3604) applied to one more long text field:
 * - `member_notes` is the base value (the API's `base_locale`) and the fallback;
 *   every other language is a row of `member_notes_translations`
 *   (`{ locale: { member_notes } }`, the API's wire shape).
 * - the inline textarea edits the **selected application language**: the base
 *   value when that is the base locale, else that language's translation,
 *   showing the base text while it has none.
 * - the globe opens every language; a blank one is dropped by the API and falls
 *   back to the base value.
 *
 * Not tied to an entity, so the Nutrition Plan Templates' notes (#4014) can
 * reuse it rather than spell the rules again.
 */

export type MemberNotesTranslations = Record<string, { member_notes?: string | null }>;

export interface MemberNotesTexts {
  member_notes: string;
  member_notes_translations: MemberNotesTranslations;
}

export interface MemberNotesLocales {
  base: string;
  translatable: string[];
}

export const EMPTY_MEMBER_NOTES: MemberNotesTexts = { member_notes: '', member_notes_translations: {} };

/** The texts a stored row seeds a form with; a row with no notes gets empty ones. */
export function memberNotesFromRow(row: {
  member_notes?: string | null;
  member_notes_translations?: MemberNotesTranslations | null;
}): MemberNotesTexts {
  return {
    member_notes: row.member_notes ?? '',
    member_notes_translations: { ...(row.member_notes_translations ?? {}) },
  };
}

/** `{ locale: value }` for the globe, the base locale's being the entity's own column. */
export function memberNotesValues(base: string, src: MemberNotesTexts): Record<string, string> {
  const out: Record<string, string> = { [base]: src.member_notes ?? '' };
  for (const [loc, v] of Object.entries(src.member_notes_translations ?? {})) {
    if (loc !== base) out[loc] = v?.member_notes ?? '';
  }
  return out;
}

/** What the globe's Apply writes back into the form. */
export function applyMemberNotesValues(
  locales: MemberNotesLocales,
  src: MemberNotesTexts,
  values: Record<string, string>,
): MemberNotesTexts {
  const translations: MemberNotesTranslations = { ...src.member_notes_translations };
  for (const loc of locales.translatable) translations[loc] = { member_notes: values[loc] ?? '' };
  return { member_notes: values[locales.base] ?? '', member_notes_translations: translations };
}

/** The notes the inline textarea shows in `viewLocale`, the base text as its fallback. */
export function memberNotesInLocale(src: MemberNotesTexts, viewLocale: string, locales: MemberNotesLocales | null): string {
  if (locales && locales.translatable.includes(viewLocale)) {
    return src.member_notes_translations[viewLocale]?.member_notes || src.member_notes || '';
  }
  return src.member_notes ?? '';
}

/** Typing into the textarea: stored under `viewLocale` when it is a translation. */
export function setMemberNotesInLocale(
  src: MemberNotesTexts,
  viewLocale: string,
  locales: MemberNotesLocales | null,
  value: string,
): MemberNotesTexts {
  if (locales && locales.translatable.includes(viewLocale)) {
    return {
      ...src,
      member_notes_translations: { ...src.member_notes_translations, [viewLocale]: { member_notes: value } },
    };
  }
  return { ...src, member_notes: value };
}

/**
 * The fields a `POST` / `PUT` sends. The map is always sent from a form seeded
 * with the stored one, so a save never clears a translation it did not show.
 */
export function memberNotesPayload(src: MemberNotesTexts): {
  member_notes: string | null;
  member_notes_translations: Record<string, { member_notes: string }>;
} {
  const member_notes_translations: Record<string, { member_notes: string }> = {};
  for (const [loc, v] of Object.entries(src.member_notes_translations ?? {})) {
    member_notes_translations[loc] = { member_notes: (v?.member_notes ?? '').trim() };
  }
  return { member_notes: (src.member_notes ?? '').trim() || null, member_notes_translations };
}
