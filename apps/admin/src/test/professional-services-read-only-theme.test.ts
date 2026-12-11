import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4304 — the Professional Services expanded read-only view (Base and Gym, one
// renderer) takes its labels, values, placeholders, card-header description and
// separator from the Global Style tokens, never a fixed colour.

const src = readFileSync(join(__dirname, '..', 'components/professionalServices/ProfessionalServicesView.tsx'), 'utf8');

function slice(from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('Professional Services read-only details follow the theme (#4304)', () => {
  it.each([
    ['the expanded body', slice('function renderExpanded(', 'function renderCardHeader(')],
    ['the card header', slice('function renderCardHeader(', 'function renderRow(')],
    ['the detail row', slice('function DetailRow(', 'function ModalField(')],
  ])('%s spells no fixed colour', (_name, body) => {
    expect(body).not.toMatch(/color: '#[0-9a-fA-F]{3,8}'/);
  });

  it('a detail row reads its label muted and its value as body text', () => {
    const row = slice('function DetailRow(', 'function ModalField(');
    expect(row).toContain('color: mutedTextColor');
    expect(row).toContain('color: bodyTextColor');
  });
});
