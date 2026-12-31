import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #1527 follow-up: the whole card opens the details; play and Register are independent.
const SRC = join(__dirname, '..');
const page = readFileSync(join(SRC, 'app', '[locale]', 'training', 'page.tsx'), 'utf8');
const media = readFileSync(join(SRC, 'components', 'ExerciseMedia.tsx'), 'utf8');
const card = readFileSync(join(SRC, 'components', 'ExerciseCardSummary.tsx'), 'utf8');
const register = readFileSync(join(SRC, 'components', 'ExerciseRegister.tsx'), 'utf8');

describe('My Training exercise card details and video (#1527)', () => {
  it('the card opens the details modal', () => {
    expect(page).toMatch(/onClick=\{\(\) => setDetailsExercise\(we\)\}/);
    expect(page).toMatch(/<ExerciseDetailsDialog/);
  });
  it('play and Register do not bubble to the card', () => {
    expect(card).toMatch(/e\.stopPropagation\(\); onPlay\(\)/);
    expect(page).toMatch(/onPlay=\{\(\) => setVideoExercise\(we\)\}/);
    expect(register).toContain('e.stopPropagation(); onOpenChange(true);');
    expect(register).toContain('<div style={styles.body} onClick={(e) => e.stopPropagation()}>');
  });
  it('the play button is rendered only when a video exists', () => {
    expect(card).toMatch(/videoUrl && videoKind === 'external'/);
    expect(card).toMatch(/videoUrl && videoKind !== null && videoKind !== 'external'/);
  });
  it('a card image is plain, not a button or video tile', () => {
    expect(media).toMatch(/if \(fill\) \{\s+if \(!thumbSrc\) return null;/);
  });
});
