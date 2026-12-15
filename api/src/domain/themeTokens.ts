// Shared by `api/src/api/themes.ts` (superadmin base themes) and
// `api/src/api/gym-themes.ts` (gym-admin customer themes) — both routers
// operate on the same `tokens` JSON shape and previously duplicated this
// validation verbatim.

import { validateMembersApp } from './membersAppTokens';
import { validateMembersAppFeatures } from './membersAppFeatures';
import { validateMembersSectionBackgrounds } from './membersSectionBackgrounds';

// Re-exported from `themeTokenFormats.ts`, which both this module and
// `membersAppTokens.ts` read (#833) — the two cannot import each other.
import { FONT_STACKS, HEX_RE } from './themeTokenFormats';
export { FONT_STACKS, HEX_RE };

export function defaultTokens() {
  return {
    v: 2,
    typography: {
      h1:    { fontFamily: 'system-ui, -apple-system, sans-serif', color: '#111827' },
      h2:    { fontFamily: 'system-ui, -apple-system, sans-serif', color: '#111827' },
      h3:    { fontFamily: 'system-ui, -apple-system, sans-serif', color: '#374151' },
      body:  { fontFamily: 'system-ui, -apple-system, sans-serif', color: '#374151' },
      small: { fontFamily: 'system-ui, -apple-system, sans-serif', color: '#6b7280' },
    },
    colors: {
      pageBackground:               '#f5f5f5',
      textColor:                    '#111827', // "Primary Text Color" in the editor — same field, relabeled per #489 §19 (alias, not a new column)
      secondaryTextColor:           '#374151',
      mutedTextColor:               '#6b7280',
      sectionHeadingTextColor:      '#888888',
      cardBackground:               '#ffffff',
      cardBorder:                   '#e5e7eb',
      separatorColor:               '#e5e7eb',
      inputBorderColor:             '#d1d5db',
      inputBackgroundColor:         '#ffffff',
      headerBackground:             '#1a1a2e',
      headerText:                   '#ffffff',
      headerSeparatorColor:         '#6c63ff',
      headerSeparatorHeight:        2,
      sidebarBackground:            '#1a1a2e',
      sidebarText:                  '#e5e7eb',
      sidebarSelectedItemBackground:'#6c63ff',
      sidebarSelectedItemText:      '#ffffff',
      sidebarHoverBackground:       '#2d2d4a',
      dropdownBackground:           '#ffffff',
      dropdownText:                 '#111827',
      dropdownHoverBackground:      '#f5f5f5',
      primaryButton:                '#6c63ff',
      primaryButtonText:            '#ffffff',
      secondaryButton:              '#ffffff',
      secondaryButtonText:          '#374151',
      statusSuccess:                '#059669',
      statusWarning:                '#d97706',
      statusError:                  '#dc2626',
      statusInfo:                   '#2563eb',
      linkColor:                    '#6c63ff',
      linkHoverColor:               '#5a52d5',
      // Calendar (#559 stages 1 & 3). Values mirror FullCalendar's own
      // built-in defaults so an unconfigured theme keeps today's calendar
      // appearance — except the event colors (stage 3), which default to the
      // purple every `scheduled` event was painted with before.
      calendarBackground:             '#ffffff',
      calendarSurfaceBackground:      '#ffffff',
      calendarHeaderBackground:       '#ffffff',
      calendarHeaderText:             '#111827',
      calendarDayText:                '#111827',
      calendarMutedDayText:           '#6b7280',
      calendarTodayBackground:        '#fffbe6',
      calendarSelectionBackground:    '#e8f6f9',
      calendarGridBorder:             '#dddddd',
      calendarTimeAxisBackground:     '#ffffff',
      calendarTimeAxisText:           '#6b7280',
      calendarWeekendBackground:      '#ffffff',
      calendarActiveAreaBackground:   '#ffffff',
      calendarDisabledSlotBackground: '#f7f7f7',
      calendarEventBackground:        '#6c63ff',
      calendarEventBorder:            '#6c63ff',
      calendarEventText:              '#ffffff',
      calendarNavButtonBackground:    '#2c3e50',
      calendarNavButtonText:          '#ffffff',
    },
  };
}

// Kept as a named export so the editor, the validator and the tests all agree
// on exactly which calendar color tokens exist (#559 stages 1 & 3).
export const CALENDAR_COLOR_FIELDS = [
  'calendarBackground', 'calendarSurfaceBackground',
  'calendarHeaderBackground', 'calendarHeaderText',
  'calendarDayText', 'calendarMutedDayText',
  'calendarTodayBackground', 'calendarSelectionBackground',
  'calendarGridBorder',
  'calendarTimeAxisBackground', 'calendarTimeAxisText',
  'calendarWeekendBackground', 'calendarActiveAreaBackground', 'calendarDisabledSlotBackground',
  'calendarEventBackground', 'calendarEventBorder', 'calendarEventText',
  'calendarNavButtonBackground', 'calendarNavButtonText',
];

// #4237 — each button's Border Color and the Danger Button's three colours;
// #4476 — the Tertiary Button's three (its dashed border style is fixed, not a
// setting). Not in defaultTokens(): a new theme stores none, so each keeps
// following its source colour (apps/admin/src/lib/themeTokens.ts,
// BUTTON_COLOR_SOURCES) until an administrator sets it.
export const BUTTON_COLOR_FIELDS = [
  'primaryButtonBorder', 'secondaryButtonBorder',
  'dangerButton', 'dangerButtonText', 'dangerButtonBorder',
  'tertiaryButton', 'tertiaryButtonText', 'tertiaryButtonBorder',
];

export const MOTIVATIONAL_SENTENCE_MAX = 200;

export function validateTokens(tokens: any): string | null {
  if (!tokens || typeof tokens !== 'object') return 'tokens must be an object';
  const { colors, typography } = tokens;
  // #833 — the Members App's own settings. Overrides only: an inherited
  // setting is not stored, so an empty or absent map is the normal case.
  const membersAppError = validateMembersApp(tokens.membersApp);
  if (membersAppError) return membersAppError;
  // #3565 / #4053 — the Members App's feature toggles moved to the gym
  // (`gyms.members_app_features`); a theme written before #4053 may still carry
  // the legacy map, which nothing reads, so it is still accepted when well-formed.
  const featuresError = validateMembersAppFeatures(tokens.membersAppFeatures);
  if (featuresError) return featuresError;
  // #3836 — which section images are also their page's background; absent is off.
  const sectionBackgroundsError = validateMembersSectionBackgrounds(tokens.membersSectionBackgrounds);
  if (sectionBackgroundsError) return sectionBackgroundsError;
  // #1755 — optional free text; empty is stored as an absent key by the editor.
  if (tokens.motivationalSentence !== undefined) {
    if (typeof tokens.motivationalSentence !== 'string') return 'motivationalSentence must be a string';
    if (tokens.motivationalSentence.length > MOTIVATIONAL_SENTENCE_MAX) return `motivationalSentence must be at most ${MOTIVATIONAL_SENTENCE_MAX} characters`;
  }
  if (colors) {
    const hexFields = [
      'pageBackground', 'textColor', 'secondaryTextColor', 'mutedTextColor', 'sectionHeadingTextColor',
      'cardBackground', 'cardBorder', 'separatorColor',
      'inputBorderColor', 'inputBackgroundColor',
      'headerBackground', 'headerText', 'headerSeparatorColor',
      'sidebarBackground', 'sidebarText',
      'sidebarSelectedItemBackground', 'sidebarSelectedItemText', 'sidebarHoverBackground',
      'dropdownBackground', 'dropdownText', 'dropdownHoverBackground',
      'primaryButton', 'primaryButtonText', 'secondaryButton', 'secondaryButtonText',
      // #4237 — optional; absent follows its source colour in the apps.
      ...BUTTON_COLOR_FIELDS,
      'statusSuccess', 'statusWarning', 'statusError', 'statusInfo',
      'linkColor', 'linkHoverColor',
      ...CALENDAR_COLOR_FIELDS,
    ];
    for (const f of hexFields) {
      if (colors[f] !== undefined && !HEX_RE.test(colors[f])) return `colors.${f} must be a hex color like #rrggbb`;
    }
    if (colors.headerSeparatorHeight !== undefined) {
      const h = Number(colors.headerSeparatorHeight);
      if (!Number.isInteger(h) || h < 0 || h > 20) return 'colors.headerSeparatorHeight must be an integer 0–20';
    }
  }
  if (typography) {
    const levels = ['h1','h2','h3','body','small'];
    for (const lv of levels) {
      if (!typography[lv]) continue;
      const { fontFamily, color } = typography[lv];
      if (fontFamily !== undefined && !FONT_STACKS.includes(fontFamily)) return `typography.${lv}.fontFamily must be one of the allowed stacks`;
      if (color !== undefined && !HEX_RE.test(color)) return `typography.${lv}.color must be a hex color`;
    }
  }
  return null;
}
