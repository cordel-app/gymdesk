import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4606 — the Assigned Plan card (an assignment and a plan In Cart alike) has one Edit, one Save
// and one Cancel. No section carries an Edit button or a Save/Cancel pair of its own: the card's
// pair closes the body, and Billing & Duration is read-only in Edit mode too. Before #4606, #2677
// placed a pair at the end of each open section. apps/admin has no component-test infra, so the
// wiring is pinned by scanning the source, comments stripped.

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (file: string) => strip(readFileSync(join(__dirname, '..', 'components', 'assignedPlan', file), 'utf8'));
const CONFIG = read('AssignedPlanConfiguration.tsx');
const ROW = read('AssignedPlanExpandedRow.tsx');
const BENEFICIARIES = read('DraftBeneficiariesEditor.tsx');

describe('Assigned Plan: one Edit, one Save, one Cancel (#4606)', () => {
  it('draws no section Edit button and no section Save/Cancel pair', () => {
    for (const src of [CONFIG, BENEFICIARIES]) {
      expect(src).not.toContain('SectionEditButton');
      expect(src).not.toContain('<SaveCancel');
      expect(src).not.toContain('<button');
    }
  });

  it('keeps Billing & Duration read-only, in Edit mode too', () => {
    const start = CONFIG.indexOf("t('section_billing_duration')");
    const body = CONFIG.slice(start, CONFIG.indexOf("t('section_membership_fee_benefit')", start));
    for (const control of ['<input', '<select', '<textarea', 'onChange', 'action=']) {
      expect(body, `${control} in Billing & Duration`).not.toContain(control);
    }
    expect(body).toContain('<BillingDurationSummary');
    expect(CONFIG).not.toContain('endpoints.billingDuration');
  });

  it('registers every editable section with the card\'s one session', () => {
    for (const key of ["'fee_benefit'", "'oneoff'", "'session'", "'periodical'"]) {
      expect(CONFIG).toContain(`useEditSessionStep(${key}`);
    }
    expect(BENEFICIARIES).toContain("useEditSessionStep('beneficiaries'");
  });

  it('closes the body with the card\'s Cancel and Save, and Save & Pay on a Draft', () => {
    const footer = ROW.slice(ROW.indexOf('{editing && ('), ROW.indexOf('<SaveFailedDialog'));
    expect(footer).toContain('onClick={cancelEdits}');
    expect(footer).toContain('saveEdits()');
    expect(footer).toContain('startSaveAndPay()');
    expect(footer.indexOf('onClick={cancelEdits}')).toBeLessThan(footer.indexOf('saveEdits()'));
  });

  it('saves the drafts before Save & Pay opens the payment', () => {
    const fn = ROW.slice(ROW.indexOf('async function startSaveAndPay'), ROW.indexOf('async function recordCashPayment'));
    expect(fn.indexOf('saveSession()')).toBeGreaterThan(-1);
    expect(fn.indexOf('saveSession()')).toBeLessThan(fn.indexOf('setPayModalOpen(true)'));
  });

  it('offers to reload the plan when Save failed after another section was written', () => {
    expect(ROW).toContain('partiallySaved(result)');
    expect(ROW).toContain('<SaveFailedDialog');
    expect(ROW).toMatch(/async function refreshAfterFailedSave\(\)[\s\S]{0,200}loadDetail\(\)/);
  });
});
