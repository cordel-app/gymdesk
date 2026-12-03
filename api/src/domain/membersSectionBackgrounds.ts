// #3836 — which Members App section images are also their section page's
// background, stored in `themes.tokens.membersSectionBackgrounds`.
//
// The General background (`background` slot) is every page's background by
// default; a section image paints its own section page only when its theme
// stores `true` for that slot. An absent key, an absent map and an explicit
// `false` all mean off, so every theme written before this ticket uses the
// General background on every page — no backfill.
//
// `next_bookings` paints a dashboard card and has no page of its own, so it is
// not one of these slots; neither is `background`, which is the default.
//
// Mirrored in apps/admin/src/lib/membersSectionBackgrounds.ts (the editor) and
// apps/member/src/lib/membersBackground.ts (the reader); a test asserts the
// three lists agree.

/** The section slots that have a page, in the editor's order. */
export const SECTION_BACKGROUND_SLOTS = [
  'training',
  'nutrition',
  'calendar',
  'bookings',
  'membership',
  'personal_goals',
] as const;
export type SectionBackgroundSlot = (typeof SECTION_BACKGROUND_SLOTS)[number];

/** `null` when the map is absent or well-formed; otherwise the 400 message. */
export function validateMembersSectionBackgrounds(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return 'membersSectionBackgrounds must be an object of section toggles';
  }
  for (const [key, flag] of Object.entries(value as Record<string, unknown>)) {
    if (!(SECTION_BACKGROUND_SLOTS as readonly string[]).includes(key)) {
      return `membersSectionBackgrounds.${key} is not a Members App section`;
    }
    if (flag !== null && typeof flag !== 'boolean') {
      return `membersSectionBackgrounds.${key} must be a boolean`;
    }
  }
  return null;
}
