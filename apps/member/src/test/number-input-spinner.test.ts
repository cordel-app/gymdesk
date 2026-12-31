import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMembersAppTokens } from '../lib/membersAppTokens';
import { DEFAULT_TOKENS, applyTokens, type ThemeTokens } from '../lib/themeTokens';

// #4871 — a number input's up/down buttons follow the Members App's own Input
// Background, which a Theme may set apart from the Admin's.

let written: Record<string, string>;
beforeEach(() => {
  written = {};
  (globalThis as any).document = {
    documentElement: {
      style: { setProperty: (n: string, v: string) => { written[n] = v; } },
      setAttribute: () => {},
    },
  };
});
afterEach(() => { delete (globalThis as any).document; });

function schemeFor(adminBackground: string, membersApp?: Record<string, unknown>): string {
  const tokens = {
    ...DEFAULT_TOKENS,
    colors: { ...DEFAULT_TOKENS.colors, inputBackgroundColor: adminBackground },
    ...(membersApp ? { membersApp } : {}),
  } as unknown as ThemeTokens;
  applyTokens(tokens);
  applyMembersAppTokens(tokens);
  return written['--gd-input-color-scheme'];
}

describe('#4871 number input spinner', () => {
  it('follows the inherited Input Background', () => {
    expect(schemeFor('#1e293b')).toBe('dark');
    expect(schemeFor('#ffffff')).toBe('light');
  });

  it('follows the Members App override over the Admin colour', () => {
    expect(schemeFor('#ffffff', { inputBackgroundColor: '#111827' })).toBe('dark');
    expect(schemeFor('#111827', { inputBackgroundColor: '#ffffff' })).toBe('light');
  });
});
