import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4357 — Calendar → Activities read its values, schedule, chips, hints and the
// schedule editor's member control in fixed greys (`#888`, `#aaa`, `#f0f0f0`)
// and boxed its inputs in `#fff` / `#ccc`, so a dark Theme left them unreadable
// and the editor ignored Global Style → Inputs. Every colour is the Theme's now:
// a literal survives only as the fallback of a `var(--gd-…)`, or where it is
// entity data or a semantic status (the list below says which and why).

const FILES = [
  'src/app/[locale]/activity-types/page.tsx',
  'src/app/[locale]/activity-types/IntensitySlider.tsx',
  'src/app/[locale]/calendar/MemberMultiSelect.tsx',
  'src/app/[locale]/calendar/MemberSearchInput.tsx',
];

/** The literals that are not chrome. */
const ALLOWED: Record<string, string[]> = {
  'src/app/[locale]/activity-types/page.tsx': [
    // The colour picker's starting value when the activity has none (entity data).
    "'#3b82f6'", "'#3b82f6'",
    // The Active summary count's success green (semantic).
    "'#16a34a'",
    // The hairline around the activity's own colour swatch (cards, list, read-only).
    'rgba(', 'rgba(', 'rgba(',
  ],
  // The search results panel's drop shadow.
  'src/app/[locale]/calendar/MemberSearchInput.tsx': ['rgba('],
};

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

function read(file: string): string {
  return readFileSync(join(process.cwd(), file), 'utf8');
}

describe('Calendar → Activities follows the active Theme (#4357)', () => {
  for (const file of FILES) {
    it(`${file} spells no colour outside a theme variable's fallback`, () => {
      const src = stripComments(read(file)).replace(/var\(--gd-[a-z0-9-]+,\s*[^)]*\)/g, '');
      expect((src.match(/'#[0-9a-fA-F]{3,8}'|rgba?\(/g) ?? []).sort()).toEqual([...(ALLOWED[file] ?? [])].sort());
    });
  }

  it('cancels with the themed secondary button, never a grey btnSmall', () => {
    const src = read('src/app/[locale]/activity-types/page.tsx');
    expect(src).not.toMatch(/btnSmall\('#/);
  });

  it('boxes the editor and schedule controls in the Theme\'s form control', () => {
    const src = read('src/app/[locale]/activity-types/page.tsx');
    expect(src).toMatch(/const inlineInputStyle: React\.CSSProperties = formControlStyle;/);
    expect(src).toMatch(/const inlineSelectStyle: React\.CSSProperties = formControlStyle;/);
    expect(src).toMatch(/const inlineLabelStyle: React\.CSSProperties = formFieldLabelStyle;/);
  });

  it('sizes the Waitlist dropdown to its content, capped', () => {
    const src = read('src/app/[locale]/activity-types/page.tsx');
    expect(src).toMatch(/waitlistSelectStyle: React\.CSSProperties = \{\s*\.\.\.formControlStyle,\s*width: 'auto',\s*maxWidth: 'min\(100%, 360px\)'/);
    expect(src).toMatch(/style=\{waitlistSelectStyle\}/);
  });
});
