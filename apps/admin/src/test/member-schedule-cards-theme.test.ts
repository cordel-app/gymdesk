import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4389 — Members → [Member] → Professional Services drew its weekly schedule
// cards with a white blocked-card background (`#fafafa`), an un-themed button
// text colour and fixed greys/greens/ambers, so a dark Theme left the cards
// white and their text washed out. Every colour is the Theme's now: a literal
// survives only as the fallback of a `var(--gd-…)`.

const FILES = [
  'src/app/[locale]/members/MemberPersonalTrainingSlots.tsx',
  'src/app/[locale]/members/MemberScheduleEntries.tsx',
];

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

function read(file: string): string {
  return readFileSync(join(process.cwd(), file), 'utf8');
}

describe('Professional Services schedule cards follow the active Theme (#4389)', () => {
  for (const file of FILES) {
    it(`${file} spells no colour outside a theme variable's fallback`, () => {
      const src = stripComments(read(file)).replace(/var\(--gd-[a-z0-9-]+,\s*[^)]*\)/g, '');
      expect(src.match(/'#[0-9a-fA-F]{3,8}'|rgba?\(/g) ?? []).toEqual([]);
    });
  }

  it('gives the slot cards and their button the Theme text colour', () => {
    const src = read('src/app/[locale]/members/MemberPersonalTrainingSlots.tsx');
    expect(src).toMatch(/const slotCard[^;]*color: 'var\(--gd-text,/);
    expect(src).toMatch(/const slotButton[^;]*color: 'inherit'/);
  });

  // #4474 — a slot with no free date used to draw a dashed card on the app
  // background; every slot card now has the one standard `slotCard` style.
  it('draws every slot card with the standard slotCard style, free dates or none', () => {
    const src = stripComments(read('src/app/[locale]/members/MemberPersonalTrainingSlots.tsx'));
    expect(src).not.toMatch(/slotCardBlocked/);
    expect(src).not.toMatch(/available_count\s*>\s*0\s*\?\s*slotCard/);
    expect(src).toMatch(/style=\{slotCard\}/);
  });
});
