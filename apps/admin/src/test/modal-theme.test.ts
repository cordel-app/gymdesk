import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

// #4262 — an admin modal's Cancel/Close is the Theme's Secondary Button and
// its labels, values, separators and errors read the Global Style tokens
// rather than fixed greys that vanish on a dark theme.

const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

/** The modals this ticket swept; each must stay free of the retired greys. */
const SWEPT_MODALS = [
  'components/CrudModal.tsx',
  'components/ConfirmDialog.tsx',
  'components/DependencyDialog.tsx',
  'components/assignedPlan/AssignedPlanDetailsModal.tsx',
  'components/exercises/ExerciseDetailModal.tsx',
  'components/exercises/ExerciseInfoModal.tsx',
  'components/goalLibrary/GoalDetailsModal.tsx',
  'components/nutritionLibrary/FoodDetailsModal.tsx',
  'components/nutritionLibrary/NutritionItemDetailsModal.tsx',
  'components/personalGoals/AssignedPersonalGoalDetailsModal.tsx',
  'components/personalGoals/ImportSystemPersonalGoalsModal.tsx',
  'components/professionalServices/ProfessionalServiceImageModal.tsx',
];

describe('admin modals follow Global Style', () => {
  it('draws no grey btnStyle()/btnSmall() Cancel or Close anywhere', () => {
    const offenders = sources(SRC)
      .filter((file) => /\bbtnStyle\('#(aaa|888)'\)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));
    // Not modal actions, so out of #4262's scope: the Audit Log pager and the
    // two Nutrition Library pages' Clear filters.
    expect(offenders).toEqual([
      'app/[locale]/cordel/nutrition-library/page.tsx',
      'app/[locale]/nutrition/nutrition-library/page.tsx',
      'components/AuditLogView.tsx',
    ]);
  });

  it('uses no fixed text grey, legacy variable or fixed separator in the swept modals', () => {
    for (const rel of SWEPT_MODALS) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/color: '#(888|aaa|777|666|333|c0392b)'/);
      expect(src, rel).not.toMatch(/var\(--(text-muted|card-border),/);
      expect(src, rel).not.toMatch(/solid #f[05]f[05]f[05]/);
    }
  });

  it('gives the Workout Template Details modal themed values and separator', () => {
    const page = read('app/[locale]/workout-templates/page.tsx');
    expect(page).not.toMatch(/\? '#333' : '#aaa'/);
    expect(page).not.toMatch(/borderColor: '#eee'/);
  });
});
