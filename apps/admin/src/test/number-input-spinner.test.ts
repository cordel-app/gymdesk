import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { FORM_CONTROL_THEME_CSS } from '../components/formChrome';
import { NUMBER_INPUT_SPINNER_CSS, inputColorScheme } from '../lib/numberInputSpinner';
import { DEFAULT_TOKENS, applyTokens, type ThemeTokens } from '../lib/themeTokens';

// #4871 — the up/down buttons of a number input follow the Theme's input
// colours instead of the browser's own light box.

let written: Record<string, string>;
beforeEach(() => {
  written = {};
  (globalThis as any).document = {
    documentElement: { style: { setProperty: (n: string, v: string) => { written[n] = v; } } },
  };
});
afterEach(() => { delete (globalThis as any).document; });

function schemeFor(inputBackgroundColor?: string): string {
  applyTokens({ ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, inputBackgroundColor } } as ThemeTokens);
  return written['--gd-input-color-scheme'];
}

describe('#4871 number input spinner', () => {
  it('draws the arrows in the input text colour, on every number input of the app', () => {
    expect(FORM_CONTROL_THEME_CSS).toContain(NUMBER_INPUT_SPINNER_CSS);
    const rule = NUMBER_INPUT_SPINNER_CSS.match(/input\[type="number"\]::-webkit-inner-spin-button \{([^}]*)\}/)![1];
    expect(rule).toContain('background-color: currentColor');
    expect(rule).toContain('mask:');
  });

  it('asks Firefox for the drawing that matches the Theme input background', () => {
    expect(NUMBER_INPUT_SPINNER_CSS).toContain('color-scheme: var(--gd-input-color-scheme, light)');
    expect(schemeFor('#1e293b')).toBe('dark');
    expect(schemeFor('#ffffff')).toBe('light');
    expect(schemeFor(undefined)).toBe('light');
  });

  it('judges a background by perceived brightness, not by any one channel', () => {
    expect(inputColorScheme('#0000ff')).toBe('dark');
    expect(inputColorScheme('#ffff00')).toBe('light');
    expect(inputColorScheme('#808080')).toBe('light');
    expect(inputColorScheme('#7f7f7f')).toBe('dark');
  });

  it('is the same module in the Members App', () => {
    const read = (app: string) => readFileSync(join(__dirname, '..', '..', '..', app, 'src', 'lib', 'numberInputSpinner.ts'), 'utf-8');
    expect(read('member')).toBe(read('admin'));
  });
});
