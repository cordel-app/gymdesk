/**
 * #4000 — which of the Gym → Themes page's three sections a theme is listed in.
 *
 * - `active` (Active Plans): the theme the gym runs (`is_gym_theme`, i.e.
 *   `gyms.theme_id`) or one assigned to at least one of its live Centers
 *   (`assigned_center_count`, from the API's list read). A Base Theme in use is
 *   listed here too, so a theme appears in exactly one section.
 * - `gym` (Gym Themes): the gym's own themes that are not in use.
 * - `system` (System Themes): the platform's Base Themes that are not in use.
 *
 * Pure: no React, no `t()`, so the grouping is asserted directly.
 */

export type ThemeSectionKey = 'active' | 'gym' | 'system';

export const THEME_SECTION_ORDER: readonly ThemeSectionKey[] = ['active', 'gym', 'system'];

/** The sections open when the page loads: Active Plans only. */
export const INITIAL_OPEN_THEME_SECTIONS: readonly ThemeSectionKey[] = ['active'];

export interface SectionableTheme {
  id: string;
  is_base: boolean;
  is_gym_theme: boolean;
  /** Absent on a response shape that does not report it: read as none. */
  assigned_center_count?: number | null;
}

export function isActiveTheme(theme: SectionableTheme): boolean {
  return theme.is_gym_theme || Number(theme.assigned_center_count ?? 0) > 0;
}

export function themeSectionOf(theme: SectionableTheme): ThemeSectionKey {
  if (isActiveTheme(theme)) return 'active';
  return theme.is_base ? 'system' : 'gym';
}

/** The themes of each section, in the order the list read returned them. */
export function groupThemesBySection<T extends SectionableTheme>(themes: readonly T[]): Record<ThemeSectionKey, T[]> {
  const groups: Record<ThemeSectionKey, T[]> = { active: [], gym: [], system: [] };
  for (const theme of themes) groups[themeSectionOf(theme)].push(theme);
  // The gym's default theme leads Active Plans, ahead of the Center themes.
  groups.active.sort((a, b) => Number(b.is_gym_theme) - Number(a.is_gym_theme));
  return groups;
}

/**
 * The theme expanded when the page first loads: the gym's default theme, which
 * Active Plans opens on. `null` when the gym runs none (or the filters hide it).
 */
export function initialExpandedThemeId(themes: readonly SectionableTheme[]): string | null {
  return themes.find((th) => th.is_gym_theme)?.id ?? null;
}

/**
 * The open sections after a Save: whatever was open stays open, plus the
 * section the edited theme is listed in now (a Save that assigned its first
 * Center moves it into Active Plans), so the editor stays on screen.
 */
export function openSectionsAfterSave<T extends SectionableTheme>(
  open: ReadonlySet<ThemeSectionKey>,
  themes: readonly T[],
  editedThemeId: string,
): Set<ThemeSectionKey> {
  const next = new Set(open);
  const edited = themes.find((th) => th.id === editedThemeId);
  if (edited) next.add(themeSectionOf(edited));
  return next;
}
