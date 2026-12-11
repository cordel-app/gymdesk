import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4267 — the Personal Goals read-only view (card, expanded body, Details modal)
// takes its text and separator colours from the Theme through formChrome's
// shared constants, never a fixed grey of its own.
const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');
const files = {
  section: read('components', 'goalLibrary', 'GoalLibrarySection.tsx'),
  details: read('components', 'goalLibrary', 'GoalDetailsModal.tsx'),
};

// A colour literal in code: a quoted hex, or a hex inside a `var()` fallback
// spelled in the file (the fallback belongs to formChrome, which owns it).
const HEX_LITERAL = /'#[0-9a-fA-F]{3,8}'|var\(--gd-[\w-]+,\s*#[0-9a-fA-F]{3,8}\)/;

describe('goal library read-only view follows the Theme (#4267)', () => {
  for (const [name, src] of Object.entries(files)) {
    it(`${name} spells no colour literal`, () => {
      const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
      expect(code).not.toMatch(HEX_LITERAL);
    });
  }

  it('the Details modal reads labels in secondary text and values in body text', () => {
    expect(files.details).toMatch(/color: secondaryTextColor/);
    expect(files.details).toMatch(/color: bodyTextColor/);
    expect(files.details).toMatch(/separatorColor/);
  });
});
