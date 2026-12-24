import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { SaveTrainingPlanDialog, type SavePlanConsequences } from '@/components/SaveTrainingPlanDialog';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3477 (reopened): Save on a Draft Assigned Training Plan opens one themed dialog with exactly
// Cancel, Save Draft and Save and Activate; an Active plan keeps its single Save.
// #4747: that dialog also says which active plan is replaced, and no second one follows.

const root = join(__dirname, '..', '..');
const page = readFileSync(join(root, 'src/app/[locale]/training-plans/page.tsx'), 'utf8');
const dialog = readFileSync(join(root, 'src/components/ConfirmDialog.tsx'), 'utf8');
const messages = (l: string) => JSON.parse(readFileSync(join(root, `locales/base/${l}.json`), 'utf8'));
const render = (l: string, consequences: SavePlanConsequences | null, busy = false) => renderToStaticMarkup(
  React.createElement(NextIntlClientProvider, { locale: l, messages: messages(l), timeZone: 'UTC' } as any,
    React.createElement(SaveTrainingPlanDialog, {
      consequences, busy, onSaveDraft: () => {}, onActivate: () => {}, onCancel: () => {},
    })));
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);
const LABELS: [string, string[]][] = [
  ['en', ['Cancel', 'Save Draft', 'Save and Activate']],
  ['es', ['Cancelar', 'Guardar borrador', 'Guardar y activar']],
  ['ca', ['Cancel·la', 'Desa l&#x27;esborrany', 'Desa i activa']],
];
const locale = (l: string) => JSON.parse(readFileSync(join(root, `locales/base/${l}.json`), 'utf8')).training_plans;

describe('Draft Save dialog (#3477)', () => {
  it('the editor footer offers Cancel and one Save, and Save on a Draft opens the dialog', () => {
    expect(page).not.toMatch(/onSaveAndActivate/);
    expect(page).toMatch(/setSaveChoice\(\{ row, consequences: await loadConsequences\(row\) \}\)/);
  });

  it.each(LABELS)('has exactly Cancel, Save Draft and Save and Activate, and explains each (%s)', (l, labels) => {
    for (const supersedes of [null, { name: 'Strength', count: 1 }, { name: 'Strength', count: 3 }]) {
      for (const versionDraft of [false, true]) {
        const html = render(l, { supersedes, versionDraft });
        expect(buttons(html)).toEqual(labels);
        expect(html).not.toMatch(/\{|plural|&lt;b|training_plans\./);
        expect(html.includes('&quot;Strength&quot;')).toBe(supersedes !== null);
        if (supersedes?.count === 3) expect(html).toContain('3');
      }
    }
  });

  it('says before the choice that the active plan is completed, ended and kept', () => {
    const html = render('en', { supersedes: { name: 'Strength', count: 1 }, versionDraft: false });
    expect(html).toMatch(/active plan does not change/);
    expect(html).toMatch(/&quot;Strength&quot;, will be marked Completed with yesterday as its end date, and its history is kept/);
    expect(html).not.toMatch(/If only the name/);
    expect(render('en', { supersedes: { name: 'Strength', count: 1 }, versionDraft: true })).toMatch(/If only the name/);
    expect(render('en', { supersedes: null, versionDraft: false })).not.toMatch(/Completed/);
  });

  it('draws nothing without a pending save, and every answer is disabled while busy', () => {
    expect(render('en', null)).toBe('');
    expect(render('en', { supersedes: null, versionDraft: false }, true).match(/disabled=""/g)).toHaveLength(3);
  });

  it('Save and Activate confirms the replacement it named and opens no second dialog', () => {
    const body = page.slice(page.indexOf('async function saveAndActivateFromDialog'), page.indexOf('async function confirmActivation'));
    expect(body).toMatch(/await activatePlan\(row, consequences\.supersedes !== null\)/);
    expect(body).not.toMatch(/openSupersede|setSupersede|setActivation\(/);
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
