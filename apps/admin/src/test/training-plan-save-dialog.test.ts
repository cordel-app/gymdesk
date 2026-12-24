import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3477 (reopened): Save on a Draft Assigned Training Plan opens one themed dialog with exactly
// Cancel, Save Draft and Save and Activate; an Active plan keeps its single Save.

const root = join(__dirname, '..', '..');
const page = readFileSync(join(root, 'src/app/[locale]/training-plans/page.tsx'), 'utf8');
const dialog = readFileSync(join(root, 'src/components/ConfirmDialog.tsx'), 'utf8');
const locale = (l: string) => JSON.parse(readFileSync(join(root, `locales/base/${l}.json`), 'utf8')).training_plans;

describe('Draft Save dialog (#3477)', () => {
  it('the editor footer offers Cancel and one Save, and Save on a Draft opens the dialog', () => {
    expect(page).not.toMatch(/onSaveAndActivate/);
    expect(page).toMatch(/if \(row\.status === 'draft'\) \{ setEditError\(null\); await openActivation\(row, true\); return; \}/);
  });

  it('the dialog from Save carries Cancel, Save Draft and Save and Activate', () => {
    expect(page).toMatch(/secondaryLabel=\{activation\?\.fromSave \? t\('training_plans\.save_draft'\)/);
    expect(page).toMatch(/onSecondary=\{activation\?\.fromSave \? saveDraftFromDialog/);
    expect(page).toMatch(/confirmLabel=\{activation\?\.fromSave \? t\('training_plans\.save_and_activate'\)/);
    expect(page).not.toMatch(/keep_draft/);
  });

  // #4731: a successful Save returns the card to read-only mode, a Draft's too.
  it('Save Draft persists, ends the edit session and activates nothing', () => {
    const body = page.slice(page.indexOf('async function saveDraftFromDialog'), page.indexOf('async function activatePlan'));
    expect(body).toMatch(/await putEdit\(row\)/);
    expect(body).not.toMatch(/\/activate/);
    expect(body).toMatch(/await putEdit\(row\);\s*endEdit\(\);/);
  });

  it('Cancel deletes only the Draft this Edit created, never one that was already there', () => {
    expect(page).toMatch(/setCreatedDraftId\(draft\.draft_created \? draft\.id : null\)/);
    expect(page).toMatch(/const discard = draftRow !== undefined && draftRow\.id === createdDraftId;/);
  });

  it('the dialog follows the theme: no blue or red button in the primary tone', () => {
    expect(page).toMatch(/tone="primary"/);
    expect(dialog).toMatch(/const secondaryStyle = primary \? secondaryBtnStyle : primaryBtnStyle\(\)/);
    expect(dialog).toMatch(/const confirmStyle = primary \? primaryBtnStyle\(\) : dangerBtnStyle\(\)/);
  });

  it('uses the agreed labels in every locale', () => {
    expect(locale('en').save_draft).toBe('Save Draft');
    expect(locale('en').save_and_activate).toBe('Save and Activate');
    for (const l of ['en', 'es', 'ca']) {
      for (const k of ['save_draft', 'save_and_activate', 'save_draft_title', 'save_draft_question', 'draft_saved']) {
        expect(locale(l)[k], `${l}.${k}`).toBeTruthy();
      }
    }
  });
});
