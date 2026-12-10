import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4264 — Training Plan Templates and Base Training Plan Templates render the
// same shared row, card, tree and block builder; none of them may spell a
// colour of its own where a Theme token exists. A literal is allowed only as a
// `var(--gd-…, fallback)`, so the gate strips those and comments before looking.

const APP = join(__dirname, '..', 'app', '[locale]');
const FILES = [
  'training-plan-templates/TemplateEditorRow.tsx',
  'training-plan-templates/TrainingPlanTree.tsx',
  'training-plan-templates/TemplateRowCells.tsx',
  'training-plan-templates/TrainingPlanTemplateCard.tsx',
  'workout-templates/WorkoutBlockBuilder.tsx',
];

function stripped(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/var\(--[\w-]+,\s*[^)]*\)/g, '');
}

describe('#4264 Training Plan Template chrome follows the Theme', () => {
  for (const file of FILES) {
    it(`${file} spells no colour literal`, () => {
      const src = stripped(readFileSync(join(APP, file), 'utf8'));
      expect(src.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    });
  }

  it('the template forms use the shared control box and the themed buttons', () => {
    const row = readFileSync(join(APP, 'training-plan-templates/TemplateEditorRow.tsx'), 'utf8');
    expect(row).toContain('inlineInputStyle: React.CSSProperties = formControlStyle');
    expect(row).toContain('style={secondaryBtnSmall}');
    expect(row).toContain('style={primaryBtnSmall()}');
    expect(row).not.toContain('btnSmall(');
  });

  it("the tree's selects wear the Theme's full Inputs section", () => {
    const tree = readFileSync(join(APP, 'training-plan-templates/TrainingPlanTree.tsx'), 'utf8');
    expect(tree).toMatch(/selectStyle: React\.CSSProperties = \{\s*\.\.\.inputControlColors/);
    expect(tree).toContain('...treeBlockCardStyle');
  });
});
