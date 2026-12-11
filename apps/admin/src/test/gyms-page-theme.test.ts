import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4287 — Cordel → Gyms read its labels, values, separators and error states in
// fixed hexes (`#111` values on a dark Theme's card were unreadable). Every
// colour of the page and of the Website Integration section is the Theme's now:
// a literal may survive only as the fallback of a `var(--gd-…)`.

const FILES = [
  'src/app/[locale]/system/gyms/page.tsx',
  'src/components/gyms/GymWebsiteIntegrationSection.tsx',
  'src/components/gyms/GymForm.tsx',
];

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

describe('Cordel → Gyms follows the active Theme (#4287)', () => {
  for (const file of FILES) {
    it(`${file} spells no colour outside a theme variable's fallback`, () => {
      const src = stripComments(readFileSync(join(process.cwd(), file), 'utf8'))
        .replace(/var\(--gd-[a-z0-9-]+,\s*[^)]*\)/g, '');
      expect(src.match(/'#[0-9a-fA-F]{3,8}'|rgba?\(/g) ?? []).toEqual([]);
    });
  }
});
