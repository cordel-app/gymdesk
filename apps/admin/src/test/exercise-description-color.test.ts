import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4232 — an Exercise description is body text: it takes the Theme's
// Typography body colour (`itemDescriptionTextStyle.color`), never a hardcoded grey,
// in the gym list, Cordel's Base list and the card view alike.
const ROOT = join(__dirname, '..');
const FILES = [
  'components/exercises/ExerciseCard.tsx',
  'app/[locale]/exercises/page.tsx',
  'app/[locale]/cordel/exercises/page.tsx',
];

describe('exercise description colour (#4232)', () => {
  for (const file of FILES) {
    it(`${file} renders the description with the body text style`, () => {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const lines = src.split('\n').filter((l) => /description/i.test(l) && /style=\{\{/.test(l));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain("'#666'");
      }
      expect(lines.some((l) => l.includes('color: itemDescriptionTextStyle.color'))).toBe(true);
    });
  }
});
