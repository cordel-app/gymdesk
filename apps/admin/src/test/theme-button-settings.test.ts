import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { COLOR_GROUPS } from '../components/ThemeTokensEditor';
import {
  applyTokens,
  BUTTON_COLOR_KEYS,
  BUTTON_COLOR_VARS,
  DEFAULT_TOKENS,
  resolveColorValue,
  type ThemeTokens,
} from '../lib/themeTokens';
import {
  dangerBtnSmall,
  dangerBtnStyle,
  destructiveActionColors,
  primaryActionColors,
  secondaryActionColors,
  tertiaryActionColors,
} from '../components/ui';
import {
  dashedAddBtnStyle, secondaryBtnSmall, secondaryBtnStyle, tertiaryBtnSmall, tertiaryBtnStyle,
} from '../components/formChrome';
import { treeAddBtnStyle } from '../components/workoutChrome';

// #4237 — Global Style → Buttons: Primary, Secondary and Danger Button, each
// with its background, text and Border Color.

const written: Record<string, string> = {};

function withColors(colors: Partial<ThemeTokens['colors']>): ThemeTokens {
  return { ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, ...colors } } as ThemeTokens;
}

describe('Button settings (#4237)', () => {
  beforeEach(() => {
    for (const k of Object.keys(written)) delete written[k];
    (globalThis as any).document = {
      documentElement: { style: { setProperty: (name: string, value: string) => { written[name] = value; } } },
    };
  });
  afterEach(() => { delete (globalThis as any).document; });

  it('shows four button sections in order, each with background, text and Border Color', () => {
    const buttons = COLOR_GROUPS.find((g) => g.groupKey === 'group_buttons')!;
    expect(buttons.fields.map((f) => [f.subgroup, f.key])).toEqual([
      ['primary_button', 'primaryButton'],
      ['primary_button', 'primaryButtonText'],
      ['primary_button', 'primaryButtonBorder'],
      ['secondary_button', 'secondaryButton'],
      ['secondary_button', 'secondaryButtonText'],
      ['secondary_button', 'secondaryButtonBorder'],
      ['danger_button', 'dangerButton'],
      ['danger_button', 'dangerButtonText'],
      ['danger_button', 'dangerButtonBorder'],
      ['tertiary_button', 'tertiaryButton'],
      ['tertiary_button', 'tertiaryButtonText'],
      ['tertiary_button', 'tertiaryButtonBorder'],
    ]);
  });

  it('keeps an existing theme as it was: an unset colour follows what the button drew', () => {
    const legacy = withColors({ primaryButton: '#00aa00', inputBorderColor: '#123456', statusError: '#aa0000' });
    expect(resolveColorValue(legacy, 'primaryButtonBorder')).toBe('#00aa00');
    expect(resolveColorValue(legacy, 'secondaryButtonBorder')).toBe('#123456');
    expect(resolveColorValue(legacy, 'dangerButton')).toBe('#aa0000');
    expect(resolveColorValue(legacy, 'dangerButtonText')).toBe('#ffffff');
    expect(resolveColorValue(legacy, 'dangerButtonBorder')).toBe('#aa0000');
  });

  it('#4476 — an unset Tertiary Button follows the card it sits on, the Secondary text and the Input Border', () => {
    const legacy = withColors({
      cardBackground: '#202030', secondaryButtonText: '#eeeeee', inputBorderColor: '#123456',
    });
    expect(resolveColorValue(legacy, 'tertiaryButton')).toBe('#202030');
    expect(resolveColorValue(legacy, 'tertiaryButtonText')).toBe('#eeeeee');
    expect(resolveColorValue(legacy, 'tertiaryButtonBorder')).toBe('#123456');
    const themed = withColors({ tertiaryButton: '#010203', tertiaryButtonText: '#040506', tertiaryButtonBorder: '#070809' });
    expect(resolveColorValue(themed, 'tertiaryButton')).toBe('#010203');
    expect(resolveColorValue(themed, 'tertiaryButtonText')).toBe('#040506');
    expect(resolveColorValue(themed, 'tertiaryButtonBorder')).toBe('#070809');
  });

  it('uses a configured colour, and the Danger border follows the configured Danger background', () => {
    const themed = withColors({ dangerButton: '#bb2222', secondaryButtonBorder: '#999999' });
    expect(resolveColorValue(themed, 'dangerButtonBorder')).toBe('#bb2222');
    expect(resolveColorValue(themed, 'secondaryButtonBorder')).toBe('#999999');
    // An unusable stored value is not painted.
    expect(resolveColorValue(withColors({ dangerButtonText: 'red' }), 'dangerButtonText')).toBe('#ffffff');
  });

  it('writes one CSS variable per setting', () => {
    applyTokens(withColors({ primaryButtonBorder: '#010101', dangerButton: '#020202' }));
    for (const key of BUTTON_COLOR_KEYS) expect(written[BUTTON_COLOR_VARS[key]], key).toBeDefined();
    expect(written['--gd-primary-btn-border']).toBe('#010101');
    expect(written['--gd-danger-btn']).toBe('#020202');
    expect(written['--gd-danger-btn-border']).toBe('#020202');
    expect(written['--gd-danger-btn-text']).toBe('#ffffff');
  });

  it('#4476 — writes the three Tertiary Button variables', () => {
    applyTokens(withColors({ tertiaryButton: '#0a0a0a', tertiaryButtonText: '#0b0b0b', tertiaryButtonBorder: '#0c0c0c' }));
    expect(written['--gd-tertiary-btn']).toBe('#0a0a0a');
    expect(written['--gd-tertiary-btn-text']).toBe('#0b0b0b');
    expect(written['--gd-tertiary-btn-border']).toBe('#0c0c0c');
  });

  it('#4476 — every tertiary helper wears the Tertiary Button and is always dashed', () => {
    expect(tertiaryActionColors.background).toContain('--gd-tertiary-btn,');
    expect(tertiaryActionColors.color).toContain('--gd-tertiary-btn-text');
    expect(String(tertiaryActionColors.border)).toMatch(/^1px dashed var\(--gd-tertiary-btn-border,/);
    for (const style of [tertiaryBtnStyle, tertiaryBtnSmall, dashedAddBtnStyle, treeAddBtnStyle]) {
      expect(style.background).toBe(tertiaryActionColors.background);
      expect(style.color).toBe(tertiaryActionColors.color);
      expect(style.border).toBe(tertiaryActionColors.border);
    }
    // Regular and small share the Secondary Button's geometry.
    expect(tertiaryBtnStyle.padding).toBe(secondaryBtnStyle.padding);
    expect(tertiaryBtnSmall.padding).toBe(secondaryBtnSmall.padding);
  });

  it('#4476 — no screen spells a dashed button border of its own', () => {
    const root = join(__dirname, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const name = entry.name;
        const full = join(dir, name);
        if (entry.isDirectory()) { if (name !== 'test') walk(full); continue; }
        if (!/\.tsx?$/.test(name) || full.endsWith(join('components', 'ui.tsx'))) continue;
        if (/border[A-Za-z]*:\s*['"`][^'"`]*dashed/.test(readFileSync(full, 'utf8'))) offenders.push(full);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });

  it('every button helper reads its settings', () => {
    expect(String(primaryActionColors.boxShadow)).toContain('--gd-primary-btn-border');
    expect(String(secondaryActionColors.border)).toContain('--gd-secondary-btn-border');
    expect(secondaryBtnStyle.border).toBe(secondaryActionColors.border);
    expect(secondaryBtnSmall.color).toBe(secondaryActionColors.color);
    expect(destructiveActionColors.background).toContain('--gd-danger-btn,');
    expect(destructiveActionColors.color).toContain('--gd-danger-btn-text');
    expect(String(destructiveActionColors.boxShadow)).toContain('--gd-danger-btn-border');
    expect(dangerBtnStyle().background).toBe(destructiveActionColors.background);
    expect(dangerBtnSmall().background).toBe(destructiveActionColors.background);
  });

  it('labels every setting in both theme namespaces, in en/es/ca', () => {
    const keys = [
      'label_primary_btn_border', 'label_secondary_btn_border',
      'label_danger_btn', 'label_danger_btn_text', 'label_danger_btn_border',
      'adv_subgroup_primary_button', 'adv_subgroup_secondary_button', 'adv_subgroup_danger_button',
      'label_tertiary_btn', 'label_tertiary_btn_text', 'label_tertiary_btn_border', 'adv_subgroup_tertiary_button',
    ];
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../locales/base/${locale}.json`), 'utf8'));
      for (const ns of ['gym_themes', 'themes']) {
        for (const key of keys) expect(messages[ns][key], `${locale}.${ns}.${key}`).toBeTruthy();
      }
    }
  });

  it('migrated the red destructive buttons to the Danger Button', () => {
    const files = [
      'components/ThemeLogoSymbolField.tsx',
      'components/ThemeHomeImageField.tsx',
      'components/ThemeSectionEditor.tsx',
      'components/ThemeMembersImagesEditor.tsx',
      'components/ConfirmDialog.tsx',
      'components/DependencyDialog.tsx',
      'app/[locale]/calendar/operating-hours/page.tsx',
    ];
    for (const f of files) {
      const src = readFileSync(join(__dirname, '..', f), 'utf8');
      // Error text keeps its own red: a message is not a button.
      expect(src, f).not.toMatch(/btn(Small|Style)\('#c0392b'\)/);
      expect(src, f).toMatch(/dangerBtn(Small|Style)\(\)/);
    }
  });
});
