import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4664 — Personal Goals (the gym's library and Cordel's Base one, both drawn by
// GoalLibrarySection): the full-size Image field opens the same modal the List
// thumbnail and the card already open, in the read-only view and in Edit.
//
// apps/admin has no component-test infra, so the wiring is pinned on the source
// the way staff-profile-image-viewer.test.ts (#4487) does.
const raw = readFileSync(join(__dirname, '../components/goalLibrary/GoalLibrarySection.tsx'), 'utf8');
const section = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const field = readFileSync(join(__dirname, '../components/MemberImageField.tsx'), 'utf8');

function slice(from: string, to: string): string {
  const start = section.indexOf(from);
  const end = section.indexOf(to, start + from.length);
  expect(start, from).toBeGreaterThan(-1);
  expect(end, to).toBeGreaterThan(start);
  return section.slice(start, end);
}

const form = slice('function renderInlineForm(', 'function renderReadOnly(');
const readOnly = slice('function renderReadOnly(', 'function menuItemsFor(');
const columns = slice('const columns: Column<GoalRow>[] = [', 'function renderCard(');
const card = slice('function renderCard(', 'const pageStart');

describe('#4664 Goal library image field opens the thumbnail modal', () => {
  it('renders exactly one image modal, driven by the thumbnail state', () => {
    expect(section.match(/<ProfessionalServiceImageModal/g)).toHaveLength(1);
    expect(section).toContain('onClose={() => setImageGoal(null)}');
  });

  it('keeps the List thumbnail and the card opening it', () => {
    expect(columns).toContain('setImageGoal(goal)');
    expect(card).toContain('setImageGoal(goal)');
  });

  it('opens it from the read-only Image field', () => {
    expect(readOnly).toContain('<MemberImagePreview');
    expect(readOnly).toContain("openLabel={label('image_open')}");
    expect(readOnly).toContain('onOpen={() => setImageGoal(goal)}');
  });

  it('opens it from the Edit Image field, which hands its stored image to the opener', () => {
    expect(form).toContain('<MemberImageField');
    expect(form).toContain('onOpen={() => setImageGoal(goal)}');
    expect(field).toContain("onOpen={target.kind === 'immediate' ? onOpen : undefined}");
    // A button that cannot submit a form or toggle the row.
    expect(field).toMatch(/<button type="button" onClick=\{onOpen\}/);
  });

  it('names the open button in every locale', () => {
    for (const code of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../locales/base/${code}.json`), 'utf8'));
      expect(messages.goal_library.image_open, code).toBeTruthy();
    }
  });
});
