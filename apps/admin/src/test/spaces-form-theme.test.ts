import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4263 — the Space form's inputs (create and edit) wear Global Style → Inputs:
// no hard-coded white background or grey border on a text control.

const PAGE = readFileSync(join(__dirname, '..', 'app', '[locale]', 'spaces', 'page.tsx'), 'utf8');

describe('Spaces form follows the Global Style input tokens', () => {
  it('builds its input and select styles from formControlStyle', () => {
    expect(PAGE).toMatch(/const inlineInputStyle: React\.CSSProperties = formControlStyle;/);
    expect(PAGE).toMatch(/const inlineSelectStyle: React\.CSSProperties = formControlStyle;/);
  });

  it('spells no hard-coded control background or border', () => {
    expect(PAGE).not.toMatch(/background:\s*'#fff(fff)?'/);
    expect(PAGE).not.toMatch(/border:\s*'1px solid #ccc'/);
  });
});
