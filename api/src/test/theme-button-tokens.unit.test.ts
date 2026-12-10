import { describe, expect, it } from 'vitest';
import { BUTTON_COLOR_FIELDS, defaultTokens, validateTokens } from '../domain/themeTokens';

// #4237 — each button's Border Color and the Danger Button's three colours.
describe('Theme button tokens (#4237)', () => {
  it('stores none by default, so each keeps following its source colour', () => {
    const colors = defaultTokens().colors as Record<string, unknown>;
    for (const f of BUTTON_COLOR_FIELDS) expect(colors[f], f).toBeUndefined();
  });

  it('accepts a theme saved before the settings existed', () => {
    expect(validateTokens(defaultTokens())).toBeNull();
  });

  it('accepts a hex colour for every new setting', () => {
    const tokens = defaultTokens();
    const colors: Record<string, unknown> = { ...tokens.colors };
    for (const f of BUTTON_COLOR_FIELDS) colors[f] = '#aa0000';
    expect(validateTokens({ ...tokens, colors })).toBeNull();
  });

  it('refuses a value that is not a hex colour', () => {
    for (const f of BUTTON_COLOR_FIELDS) {
      const tokens = defaultTokens();
      expect(validateTokens({ ...tokens, colors: { ...tokens.colors, [f]: 'red' } })).toBe(
        `colors.${f} must be a hex color like #rrggbb`,
      );
    }
  });
});
