import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_TOKENS, resolveAdvancedValue, type ThemeTokens } from '../lib/themeTokens';
import { FORM_CONTROL_THEME_CSS } from '../components/formChrome';

// #4377 — a disabled control (a Product's Sharing type locked to Family) must
// stay legible under the active theme: its background follows the theme's
// Input Background while unset, and its text keeps the Input Text colour at
// full opacity instead of the browser's dimmed disabled look.

function dark(advanced: ThemeTokens['advanced'] = {}): ThemeTokens {
  return {
    ...DEFAULT_TOKENS,
    colors: { ...DEFAULT_TOKENS.colors, inputBackgroundColor: '#1f2937', textColor: '#f9fafb' },
    advanced,
  };
}

function disabledRule(): string {
  const m = FORM_CONTROL_THEME_CSS.match(/select:disabled[^{]*\{([^}]*)\}/);
  expect(m).not.toBeNull();
  return m![1];
}

describe('#4377 disabled input theming', () => {
  it('an unset Input Disabled Background follows the theme Input Background', () => {
    expect(resolveAdvancedValue(dark(), 'inputDisabledBg')).toBe('#1f2937');
    expect(resolveAdvancedValue(dark(), 'inputTextColor')).toBe('#f9fafb');
    expect(resolveAdvancedValue({ ...DEFAULT_TOKENS, advanced: {} }, 'inputDisabledBg'))
      .toBe(DEFAULT_TOKENS.colors.inputBackgroundColor);
  });

  it('a configured Input Disabled Background still wins', () => {
    expect(resolveAdvancedValue(dark({ inputDisabledBg: '#374151' }), 'inputDisabledBg')).toBe('#374151');
  });

  it('a disabled control keeps the Input Text colour at full opacity', () => {
    const rule = disabledRule();
    expect(rule).toContain('--gd-input-disabled-bg');
    expect(rule).toMatch(/color:\s*var\(--gd-input-text/);
    expect(rule).toMatch(/opacity:\s*1/);
  });

  it('the Product Sharing type stays a disabled themed select in Edit mode', () => {
    const src = readFileSync(join(__dirname, '../app/[locale]/financials/products/page.tsx'), 'utf8');
    const label = src.indexOf("{t('sharing_type')}</label>");
    expect(label).toBeGreaterThan(-1);
    const i = src.indexOf('<select', label);
    expect(i).toBeGreaterThan(-1);
    const block = src.slice(i, i + 400);
    expect(block).toContain('style={formControlStyle}');
    expect(block).toContain('disabled={sharingTypeLockedToIndividual(form)}');
  });
});
