import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// #3649 — the Membership Plan editor's Save Changes / Cancel pair sits after
// every section of the card, never under GENERAL in the middle of the form.
const pageSrc = readFileSync(resolve(__dirname, '../app/[locale]/plans/page.tsx'), 'utf8');

describe('#3649 plan editor actions at the bottom', () => {
  it('renders exactly one card-level Save/Cancel pair for the plan editor', () => {
    expect(pageSrc.match(/onClick=\{\(\) => handleInlineSave\(plan\)\}/g)).toHaveLength(1);
    expect(pageSrc.match(/onClick=\{cancelEdit\}/g)).toHaveLength(1);
  });

  it('places that pair after the last section (the Billing Event Simulation), not under GENERAL', () => {
    const save = pageSrc.indexOf('handleInlineSave(plan)}');
    const general = pageSrc.indexOf("t('plans.section_general')");
    const pricing = pageSrc.indexOf('PRICING (§4)');
    const media = pageSrc.indexOf("t('plans.section_media')");
    const simulation = pageSrc.indexOf('BILLING EVENT SIMULATION');
    expect(general).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(pricing);
    expect(save).toBeGreaterThan(media);
    expect(save).toBeGreaterThan(simulation);
  });

  it('is rendered only in Edit mode, with the save error beside it', () => {
    expect(pageSrc).toMatch(/\{isEditing && \(\s*<div style=\{\{ marginTop: 16 \}\}>\s*\{editError &&/);
  });
});
