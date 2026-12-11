import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4307 — a modal's actions take the Theme's button roles (Primary, Secondary,
// Danger), never `btnStyle()` / `btnSmall()`, whose default is `--brand` (the
// sidebar's selected colour) and whose argument is a hard-coded hex.

const SRC = join(__dirname, '..');

const MODAL_SOURCES = [
  'components/ViewAuditLogButton.tsx',
  'app/[locale]/exercises/ImportExercisesModal.tsx',
  'app/[locale]/training-plans/NewTrainingPlanDialog.tsx',
  'app/[locale]/nutrition/AssignNutritionPlanDialog.tsx',
  'app/[locale]/nutrition/NewNutritionPlanDialog.tsx',
  'app/[locale]/members/MemberPaymentsModal.tsx',
  'components/CrudModal.tsx',
  'components/ConfirmDialog.tsx',
];

describe('modal actions follow the Theme button roles', () => {
  it.each(MODAL_SOURCES)('%s uses no generic brand button helper', (file) => {
    const src = readFileSync(join(SRC, file), 'utf8');
    expect(src).not.toMatch(/\bbtn(Style|Small)\(/);
  });

  it('View Audit Log is the Theme Primary Button in both sizes', () => {
    const src = readFileSync(join(SRC, 'components/ViewAuditLogButton.tsx'), 'utf8');
    expect(src).toMatch(/primaryBtnSmall\(\) : primaryBtnStyle\(\)/);
    expect(src).not.toMatch(/color\?: string/);
  });
});
