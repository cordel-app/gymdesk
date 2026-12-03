// #3836 — whether a Members App section image is also its section page's
// background, stored in `tokens.membersSectionBackgrounds` beside (never inside)
// the visual settings. Off unless the theme stores `true`; the editor stores
// only `true` and removes the key otherwise, so an unchecked box leaves no
// trace and a theme saved before this ticket keeps the General background on
// every page.
//
// Mirrors api/src/domain/membersSectionBackgrounds.ts and the reader in
// apps/member/src/lib/membersBackground.ts; a test asserts the lists agree.
import type { ThemeTokens } from './themeTokens';

/** The section slots that have a page; `next_bookings` (a card) and `background` have no checkbox. */
export const SECTION_BACKGROUND_SLOTS = [
  'training',
  'nutrition',
  'calendar',
  'bookings',
  'membership',
  'personal_goals',
] as const;
export type SectionBackgroundSlot = (typeof SECTION_BACKGROUND_SLOTS)[number];

export function isSectionBackgroundSlot(slot: string): slot is SectionBackgroundSlot {
  return (SECTION_BACKGROUND_SLOTS as readonly string[]).includes(slot);
}

export function isSectionBackgroundEnabled(tokens: ThemeTokens | null | undefined, slot: SectionBackgroundSlot): boolean {
  return tokens?.membersSectionBackgrounds?.[slot] === true;
}

export function withSectionBackground(tokens: ThemeTokens, slot: SectionBackgroundSlot, on: boolean): ThemeTokens {
  const next: Record<string, boolean> = { ...(tokens.membersSectionBackgrounds ?? {}) };
  if (on) next[slot] = true;
  else delete next[slot];
  const { membersSectionBackgrounds: _drop, ...rest } = tokens;
  return Object.keys(next).length > 0 ? { ...rest, membersSectionBackgrounds: next } : rest;
}
