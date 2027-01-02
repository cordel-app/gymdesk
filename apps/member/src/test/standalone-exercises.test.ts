import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #1916 — the Add Exercise section of My Training. No component-test infra, so
// (like training-block-result.test.ts) the wiring is pinned by source scan; the
// behaviour is covered by api/src/test/me-standalone-exercises.test.ts.
const SRC = join(__dirname, '..');
const page = readFileSync(join(SRC, 'app', '[locale]', 'training', 'page.tsx'), 'utf8');
const section = readFileSync(join(SRC, 'components', 'StandaloneExercises.tsx'), 'utf8');
const register = readFileSync(join(SRC, 'components', 'ExerciseRegister.tsx'), 'utf8');

describe('My Training — Add Exercise (#1916)', () => {
  it('renders the section for the selected day', () => {
    expect(page).toContain('<StandaloneExercises date={selectedDate} onViewProgress={viewProgress} />');
  });
  it('offers Register, never Mark done, and logs through the exercise-log model', () => {
    expect(section).not.toContain('mark_done');
    expect(section).toContain('target={{ standalone_exercise_id: item.id }}');
    expect(register).toContain("t('training.register')");
    expect(register).toContain('/me/exercise-logs');
  });
  it('draws the same card as a plan exercise (#1955, #3998): shared card, full-width Register', () => {
    expect(section).toContain('<ExerciseCardSummary exercise={asExercise(item)}');
    expect(page).toContain('<ExerciseCardSummary exercise={we}');
    expect(section).toContain('exercise_image_url');
    // #4898: both cards use the one Register, with its full-width button.
    expect(section).toContain('<ExerciseRegister');
    expect(page).toContain('<ExerciseRegister');
    expect(register).toContain('calc(100% - 24px)');
  });
  it('opens the same details modal and video viewer as a plan exercise (#3998)', () => {
    expect(section).toContain('onClick={() => setDetailsItem(item)}');
    expect(section).toContain('<ExerciseDetailsDialog exercise={asExercise(detailsItem)}');
    expect(section).toContain('onPlay={() => setVideoItem(item)}');
    expect(section).toContain('<ExerciseVideoViewer');
    // Remove never opens the details (nor does Register: training-exercise-details.test.ts).
    expect(section).toContain('e.stopPropagation(); remove(item);');
  });
  it('titles the section Other Exercises Trained and keeps a left-aligned, content-width Add Exercise button (#3475)', () => {
    const en = JSON.parse(readFileSync(join(SRC, '..', 'locales', 'base', 'en.json'), 'utf8')).training;
    expect(en.standalone_title).toBe('Other Exercises Trained');
    expect(en.standalone_add).toBe('Add Exercise');
    const btn = section.match(/addExerciseBtn: \{[^}]*\}/)?.[0] ?? '';
    expect(btn).toContain("width: 'auto'");
    expect(btn).toContain('marginTop: 16');
    expect(btn).not.toContain("width: '100%'");
  });
  it('has its locale keys in every language', () => {
    for (const code of ['en', 'es', 'ca']) {
      const training = JSON.parse(readFileSync(join(SRC, '..', 'locales', 'base', `${code}.json`), 'utf8')).training;
      for (const key of ['standalone_title', 'standalone_add', 'standalone_search', 'standalone_none', 'standalone_empty']) {
        expect(training[key], `${code}.${key}`).toBeTruthy();
      }
    }
  });
});
