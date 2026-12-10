import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4270 — the Plans expanded read-only view (and the shared sections it renders)
// takes its text, separators and neutral pills from the Global Style tokens.
// A literal hex is allowed only as a `var(--gd-…, #fallback)` fallback.

const SRC = join(__dirname, '..');
const FILES = [
  'app/[locale]/plans/page.tsx',
  'app/[locale]/plans/PlanCard.tsx',
  'app/[locale]/plans/PlanImageDetails.tsx',
  'components/BillingDurationExplanations.tsx',
  'components/BillingEventSimulation.tsx',
  'components/BillingEventSimulationChart.tsx',
  'components/BillingEventSimulationPanel.tsx',
  'components/ProductBenefits.tsx',
];

describe('Plans read-only details follow the theme (#4270)', () => {
  it.each(FILES)('%s spells no text colour or separator outside a theme variable', (file) => {
    const src = readFileSync(join(SRC, file), 'utf8');
    expect(src).not.toMatch(/\bcolor: '#[0-9a-fA-F]{3,8}'/);
    expect(src).not.toMatch(/'1px solid #[0-9a-fA-F]{3,8}'/);
  });

  it('the Example Timeline header, separators and cycle marks follow the theme', () => {
    const src = readFileSync(join(SRC, 'components/ExampleTimeline.tsx'), 'utf8');
    expect(src).toContain("export const TIMELINE_CYCLE_LINE = 'var(--gd-card-border, #e5e7eb)'");
    expect(src).toContain("export const TIMELINE_CYCLE_TEXT = 'var(--gd-text-muted, #b0b0b0)'");
    expect(src).not.toMatch(/'1px solid #[0-9a-fA-F]{3,8}'/);
  });
});
