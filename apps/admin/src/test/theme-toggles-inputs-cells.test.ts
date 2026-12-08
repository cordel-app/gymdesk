import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ADVANCED_ATTRIBUTES,
  ADVANCED_COLOR_SOURCES,
  CELL_FONT_SIZE_INHERITED,
  COMPONENT_ADVANCED_VARS,
  DEFAULT_ADVANCED,
  DEFAULT_TOKENS,
  applyTokens,
  resolveAdvancedValue,
  type ThemeTokens,
} from '../lib/themeTokens';
import { FORM_CONTROL_THEME_CSS, formControlStyle, formValueStyle, itemNameTextStyle } from '../components/formChrome';
import { listMutedCellTextStyle, listTruncatedCellStyle } from '../components/listChrome';
import { switchTrackStyle, viewToggleSegmentStyle } from '../components/toggleChrome';

// #4028 — Buttons & Toggles, Input Text Color, select theming, typography-driven
// item text and the table cell text settings. Base and Custom Themes both render
// ThemeColorsEditor over the same ADVANCED_ATTRIBUTES, so one declaration covers
// both editors; these tests pin the declaration, the resolution and the wiring.

function stubDocument(): Record<string, string> {
  const written: Record<string, string> = {};
  (globalThis as any).document = {
    documentElement: { style: { setProperty: (n: string, v: string) => { written[n] = v; } } },
  };
  return written;
}

function theme(colors: Partial<ThemeTokens['colors']> = {}, advanced: ThemeTokens['advanced'] = {}): ThemeTokens {
  return { ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, ...colors }, advanced };
}

describe('#4028 theme settings', () => {
  let written: Record<string, string>;
  beforeEach(() => { written = stubDocument(); });
  afterEach(() => { delete (globalThis as any).document; });

  it('groups the toggle settings under Buttons & Toggles, apart from the button ones', () => {
    const toggles = ADVANCED_ATTRIBUTES.filter((a) => a.subgroup === 'toggles');
    expect(toggles.map((a) => a.key)).toEqual([
      'toggleTrackBackground', 'toggleBorderColor', 'toggleActiveTrackBackground',
      'toggleInactiveTrackBackground', 'toggleThumbColor', 'toggleActiveTextColor', 'toggleInactiveTextColor',
    ]);
    expect(toggles.every((a) => a.group === 'group_buttons')).toBe(true);
    const buttonKeys = ADVANCED_ATTRIBUTES.filter((a) => a.group === 'group_buttons' && !a.subgroup).map((a) => a.key);
    expect(buttonKeys).toContain('buttonBorderRadius');
  });

  it('declares Input Text Color under Inputs and the four cell settings under Tables', () => {
    const groupOf = (k: string) => ADVANCED_ATTRIBUTES.find((a) => a.key === k)?.group;
    expect(groupOf('inputTextColor')).toBe('group_inputs');
    for (const k of ['cellTextColor', 'mutedCellTextColor', 'cellFontSize', 'mutedCellFontSize']) {
      expect(groupOf(k)).toBe('group_tables');
    }
    expect(DEFAULT_ADVANCED.cellFontSize).toBe('');
    expect(DEFAULT_ADVANCED.mutedCellFontSize).toBe('13px');
  });

  it('an unset colour follows its source colour, so an existing theme keeps its look', () => {
    const t = theme({ primaryButton: '#112233', sidebarSelectedItemBackground: '#445566', textColor: '#010203' });
    expect(resolveAdvancedValue(t, 'toggleActiveTrackBackground')).toBe('#112233');
    expect(resolveAdvancedValue(t, 'toggleActiveTextColor')).toBe('#445566');
    expect(resolveAdvancedValue(t, 'inputTextColor')).toBe('#010203');
    expect(resolveAdvancedValue(t, 'cellTextColor')).toBe('#010203');
    expect(resolveAdvancedValue(t, 'mutedCellTextColor')).toBe('#555555');
  });

  it('a configured value wins, and an unusable one falls back', () => {
    expect(resolveAdvancedValue(theme({}, { inputTextColor: '#abcdef' }), 'inputTextColor')).toBe('#abcdef');
    expect(resolveAdvancedValue(theme({}, { inputTextColor: 'blue-ish' }), 'inputTextColor')).toBe(DEFAULT_TOKENS.colors.textColor);
  });

  it('Cell Font Size is inherited by default and a configured size is written', () => {
    expect(resolveAdvancedValue(theme(), 'cellFontSize')).toBe(CELL_FONT_SIZE_INHERITED);
    expect(resolveAdvancedValue(theme({}, { cellFontSize: '14px' }), 'cellFontSize')).toBe('14px');
    expect(resolveAdvancedValue(theme(), 'mutedCellFontSize')).toBe('13px');
  });

  it('applyTokens writes every new variable, for a theme saved before they existed', () => {
    applyTokens({ ...DEFAULT_TOKENS, advanced: undefined });
    for (const cssVar of Object.values(COMPONENT_ADVANCED_VARS)) expect(written[cssVar]).toBeTruthy();
    expect(written['--gd-cell-muted-font-size']).toBe('13px');
    expect(written['--gd-input-radius']).toBe('6px');
  });

  it('every colour source names an existing theme colour', () => {
    for (const source of Object.values(ADVANCED_COLOR_SOURCES)) expect(DEFAULT_TOKENS.colors[source]).toBeTruthy();
  });

  it('labels every new setting in both theme namespaces of every locale', () => {
    const keys = [
      ...ADVANCED_ATTRIBUTES.filter((a) => a.key in COMPONENT_ADVANCED_VARS && a.key !== 'inputFocusBorderColor').map((a) => a.labelKey),
      'adv_subgroup_toggles', 'adv_value_inherited',
    ];
    for (const locale of ['en', 'es', 'ca']) {
      const json = JSON.parse(readFileSync(join(__dirname, `../../locales/base/${locale}.json`), 'utf8'));
      for (const ns of ['themes', 'gym_themes']) {
        for (const k of keys) expect(json[ns][k], `${locale}.${ns}.${k}`).toBeTruthy();
      }
    }
    const en = JSON.parse(readFileSync(join(__dirname, '../../locales/base/en.json'), 'utf8'));
    expect(en.themes.group_buttons).toBe('Buttons & Toggles');
    expect(en.gym_themes.group_buttons).toBe('Buttons & Toggles');
  });
});

describe('#4028 component wiring', () => {
  it('toggles read only toggle variables, never a hardcoded state colour', () => {
    const on = viewToggleSegmentStyle(true, 0, 2);
    const off = viewToggleSegmentStyle(false, 1, 2);
    expect(String(on.color)).toContain('--gd-toggle-active-text');
    expect(String(off.color)).toContain('--gd-toggle-inactive-text');
    expect(String(switchTrackStyle(true).background)).toContain('--gd-toggle-active-track-bg');
    expect(String(switchTrackStyle(false).background)).toContain('--gd-toggle-inactive-track-bg');
    for (const file of ['components/exercises/ExerciseViewToggle.tsx', 'app/[locale]/plans/PlanViewToggle.tsx', 'components/YesNoToggle.tsx']) {
      const src = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(src, file).not.toMatch(/['"]#[0-9a-fA-F]{3,6}\b|var\(--brand/);
    }
  });

  it('inputs and selects wear the Theme input text, background, focus and disabled settings', () => {
    expect(String(formControlStyle.color)).toContain('--gd-input-text');
    expect(String(formControlStyle.borderRadius)).toContain('--gd-input-radius');
    expect(FORM_CONTROL_THEME_CSS).toMatch(/select option[^{]*\{[^}]*--gd-input-bg/);
    expect(FORM_CONTROL_THEME_CSS).toContain('--gd-input-focus-border');
    expect(FORM_CONTROL_THEME_CSS).toContain('--gd-input-disabled-bg');
  });

  it('item text and read-only values come from Typography', () => {
    expect(String(itemNameTextStyle.color)).toContain('--gd-color-h3');
    expect(String(itemNameTextStyle.fontFamily)).toContain('--gd-font-h3');
    expect(String(formValueStyle.color)).toContain('--gd-color-body');
  });

  it('table cells read the cell settings and keep their truncation, never a font family', () => {
    expect(listTruncatedCellStyle.textOverflow).toBe('ellipsis');
    expect(String(listTruncatedCellStyle.color)).toContain('--gd-cell-text');
    expect(String(listMutedCellTextStyle.fontSize)).toContain('--gd-cell-muted-font-size');
    expect(listTruncatedCellStyle.fontFamily).toBeUndefined();
    const members = readFileSync(join(__dirname, '../app/[locale]/members/page.tsx'), 'utf8');
    expect(members).not.toMatch(/fontSize: 13, color: '#555'/);
  });
});

// #4054 — one background colour per button type, and toggle labels say "text".
describe('#4054 Buttons & Toggles simplification', () => {
  const RETIRED = ['primaryBtnHoverBg', 'primaryBtnActiveBg', 'secondaryBtnHoverBg'];

  it('offers no per-state button background setting', () => {
    const keys = ADVANCED_ATTRIBUTES.map((a) => a.key as string);
    for (const k of RETIRED) {
      expect(keys).not.toContain(k);
      expect(Object.keys(DEFAULT_ADVANCED)).not.toContain(k);
    }
  });

  it('a stored retired value writes no CSS variable', () => {
    const written = stubDocument();
    applyTokens({ ...DEFAULT_TOKENS, advanced: { ...DEFAULT_ADVANCED, primaryBtnHoverBg: '#ff0000' } } as unknown as ThemeTokens);
    expect(Object.values(written)).not.toContain('#ff0000');
    delete (globalThis as any).document;
  });

  it('names the toggle label settings as text colours in English', () => {
    const en = JSON.parse(readFileSync(join(__dirname, '../../locales/base/en.json'), 'utf8'));
    const ns = Object.values(en).filter((v: any) => v && typeof v === 'object' && v.adv_toggle_active_text) as any[];
    expect(ns.length).toBeGreaterThan(0);
    for (const n of ns) {
      expect(n.adv_toggle_active_text).toBe('Toggle active text color');
      expect(n.adv_toggle_inactive_text).toBe('Toggle inactive text color');
      expect(n.adv_primary_btn_hover_bg).toBeUndefined();
    }
  });
});
