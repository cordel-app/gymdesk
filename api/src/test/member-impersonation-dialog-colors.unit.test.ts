import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { membersAppCssVars } from '../../../apps/member/src/lib/membersAppTokens';
import { DEFAULT_TOKENS, type ThemeTokens } from '../../../apps/member/src/lib/themeTokens';

// #4184 — the Members App's Impersonate a Member dialog paints every piece of
// text with a Members App text colour, and those colours keep their override /
// inherit behaviour. In the API suite because CI runs `npm test` in `api/` only.

const DIALOG = readFileSync(
  join(__dirname, '../../../apps/member/src/components/MemberImpersonationDialog.tsx'),
  'utf8',
);

function themeWith(colors: Partial<ThemeTokens['colors']>, membersApp?: Record<string, unknown>): ThemeTokens {
  return {
    ...DEFAULT_TOKENS,
    colors: { ...DEFAULT_TOKENS.colors, ...colors },
    ...(membersApp ? { membersApp } : {}),
  } as ThemeTokens;
}

describe('Members App text colours (#4184)', () => {
  it('Text 1 overrides the Global Primary Text Color when set', () => {
    const vars = membersAppCssVars(themeWith({ textColor: '#000000' }, { text1Color: '#ffffff' }));
    expect(vars['--gd-text']).toBe('#ffffff');
  });

  it('Text 1 inherits the Global Primary Text Color when not set', () => {
    const vars = membersAppCssVars(themeWith({ textColor: '#000000' }));
    expect(vars['--gd-text']).toBe('#000000');
  });

  it('Text 2 and Text 3 override or inherit their Global colours', () => {
    const inherited = membersAppCssVars(themeWith({ secondaryTextColor: '#222222', mutedTextColor: '#333333' }));
    expect(inherited['--gd-text-secondary']).toBe('#222222');
    expect(inherited['--gd-text-muted']).toBe('#333333');
    const overridden = membersAppCssVars(themeWith(
      { secondaryTextColor: '#222222', mutedTextColor: '#333333' },
      { text2Color: '#aaaaaa', text3Color: '#bbbbbb' },
    ));
    expect(overridden['--gd-text-secondary']).toBe('#aaaaaa');
    expect(overridden['--gd-text-muted']).toBe('#bbbbbb');
  });
});

describe('Impersonate a Member dialog text colours (#4184)', () => {
  it('sets Text 1 on the panel', () => {
    expect(DIALOG).toMatch(/background: memberTheme\.modalSurface, color: memberTheme\.text,/);
  });

  it('names Text 1 on the title, the member names and every button (buttons do not inherit color)', () => {
    expect(DIALOG).toMatch(/<h2 style=\{\{[^}]*color: memberTheme\.text/);
    expect(DIALOG).toMatch(/fontWeight: 600, fontSize: 14, color: memberTheme\.text \}\}>\{c\.name\}/);
    const buttons = DIALOG.split('<button').slice(1).map((b) => b.split('</button>')[0]);
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const b of buttons) expect(b).toMatch(/color: memberTheme\.text/);
  });

  it('colours the search text with Text 1 and its placeholder with Text 3', () => {
    expect(DIALOG).toMatch(/background: memberTheme\.inputBackground, color: memberTheme\.text/);
    expect(DIALOG).toMatch(/::placeholder \{ color: \$\{memberTheme\.textMuted\}/);
    expect(DIALOG).toMatch(/className=\{SEARCH_INPUT_CLASS\}/);
  });

  it('spells no text colour literal', () => {
    expect(DIALOG).not.toMatch(/color: ['"]#/);
    expect(DIALOG).not.toMatch(/color: ['"](white|black)['"]/);
  });
});
