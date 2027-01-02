import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #1297 — My Training: themed Mark done, Done! chip, inline exercise logs.
const page = readFileSync(join(__dirname, '..', 'app', '[locale]', 'training', 'page.tsx'), 'utf-8');

describe('My Training inline logs (#1297)', () => {
  it('does not hardcode the Mark done colour', () => {
    expect(page).not.toMatch(/blockDoneBtn:[^\n]*statusSuccess/);
  });
  it('shows the Done! chip on a Fully Done block and disables the level it already holds (#3494)', () => {
    expect(page).toContain("blockLevelOn(doneBlocks, block.id) === 'done'");
    expect(page).toContain("disabled={pending || level === 'done'}");
    expect(page).toContain("t('training.done')");
  });
  it('saves only through the form (#4898), never on blur, and links to My Progress instead of listing recent sets', () => {
    expect(page).not.toContain('onBlur');
    expect(page).not.toContain('/me/exercise-logs?');
    expect(page).toContain('onViewProgress={viewProgress}');
    expect(page).toContain('<MemberProgress exerciseId={progressExercise} />');
  });
});
