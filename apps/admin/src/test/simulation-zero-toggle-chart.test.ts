import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #3769 — the "Show €0 billing events" toggle filters the Billing Simulation
// Details list only; the chart above it never depends on it, on the Membership
// Plan card and the Assigned Plan card (and the Member's Products tab) alike,
// which all render the one shared panel.
const panel = readFileSync(join(__dirname, '..', 'components/BillingEventSimulationPanel.tsx'), 'utf8');

function element(src: string, tag: string): string {
  const start = src.indexOf(`<${tag}\n`);
  expect(start, tag).toBeGreaterThanOrEqual(0);
  return src.slice(start, src.indexOf('/>', start));
}

describe('Billing Event Simulation panel — €0 toggle', () => {
  it('the chart always plots every period, whatever the toggle', () => {
    const chart = element(panel, 'BillingEventSimulationChart');
    expect(chart).toMatch(/\n\s*showZero\n/);
    expect(chart).not.toContain('showZero={');
  });

  it('the toggle state reaches the details list only', () => {
    const details = element(panel, 'BillingEventSimulation');
    expect(details).toContain('showZero={showZero}');
    expect(details).toContain('onShowZeroChange={setShowZero}');
    expect(panel.match(/showZero=\{showZero\}/g)).toHaveLength(1);
  });
});
