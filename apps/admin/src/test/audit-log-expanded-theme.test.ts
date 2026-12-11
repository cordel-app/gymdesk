import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// Regression test for #4308 — the Audit Log's expanded row painted '#fafafa'
// and its Previous/New JSON panels '#fff', so on a dark Theme the row read as
// a bright white block. Both now come from the Theme's surface tokens.

const source = readFileSync(join(__dirname, '..', 'components', 'AuditLogView.tsx'), 'utf-8');

describe('Audit Log expanded row follows the Theme (#4308)', () => {
  it('paints no hard-coded background', () => {
    expect(source).not.toMatch(/background:\s*'#[0-9a-fA-F]{3,8}'/);
  });

  it('uses the card surface for the row and a theme surface for the JSON panels', () => {
    expect(source).toMatch(/colSpan=\{cols\} style=\{\{ padding: 12, background: cardBackgroundColor \}\}/);
    expect(source).toMatch(/const diffCode: React\.CSSProperties = \{ background: LIST_HEADER_BACKGROUND,/);
  });
});
