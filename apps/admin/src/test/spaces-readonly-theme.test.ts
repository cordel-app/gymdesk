import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4298 — the expanded, read-only Space row read its headings, labels, values,
// notes and empty values in fixed greys, so a dark Theme's card showed near-black
// text on a dark surface. That block (and the two sub-components it renders)
// now spells colours only as the fallback of a `var(--gd-…)`.

const src = readFileSync(join(process.cwd(), 'src/app/[locale]/spaces/page.tsx'), 'utf8');

function slice(start: string, end: string): string {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return src.slice(from, to);
}

function literalColours(block: string): string[] {
  return block.replace(/var\(--gd-[a-z0-9-]+,\s*[^)]*\)/g, '').match(/'#[0-9a-fA-F]{3,8}'|rgba?\(/g) ?? [];
}

describe('Spaces read-only details follow the active Theme (#4298)', () => {
  it('the expanded read-only block spells no fixed colour', () => {
    expect(literalColours(slice('Read-only expanded sections', '</div>\n        )}'))).toEqual([]);
  });

  it('DetailRow and the read-only colour roles are theme variables', () => {
    expect(literalColours(slice('function DetailRow', '// ─── Styles'))).toEqual([]);
    expect(literalColours(slice('const READ_ONLY_HEADING_COLOR', 'function SectionHeader'))).toEqual([]);
  });

  it('every read-only section heading is themed', () => {
    const block = slice('Read-only expanded sections', '</div>\n        )}');
    const headers = block.match(/<SectionHeader [^>]*\/>/g) ?? [];
    expect(headers.length).toBe(3);
    for (const h of headers) expect(h).toContain('themed');
  });
});
