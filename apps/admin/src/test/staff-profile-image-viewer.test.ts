import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4487 — Staff: the read-only view shows the profile image and the same
// sections as Edit, and the list thumbnail, the read-only image and the Edit
// image all open one modal with the 1080 × 1080 master.
//
// apps/admin has no component-test infra, so the wiring is pinned on the source
// the way member-profile-image-viewer.test.ts (#3705) does.
const raw = readFileSync(join(__dirname, '../app/[locale]/staff/page.tsx'), 'utf8');
const page = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const field = readFileSync(join(__dirname, '../components/MemberImageField.tsx'), 'utf8');

function slice(from: string, to: string): string {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start + from.length);
  expect(start, from).toBeGreaterThan(-1);
  expect(end, to).toBeGreaterThan(start);
  return page.slice(start, end);
}

const readOnly = slice('function renderReadOnlyProfile(', 'function applyImageChange(');
const editor = slice('function renderInlineEditor()', 'function renderMemberRow(');
const media = slice('function renderMedia()', 'function renderInlineEditor()');
const row = slice('function renderMemberRow(', 'function renderNewRow()');

describe('#4487 Staff profile image and read-only fields', () => {
  it('renders exactly one image modal, the shared one, on the master image', () => {
    expect(page.match(/<ProfessionalServiceImageModal/g)).toHaveLength(1);
    expect(page).toContain('imageUrl: imagePreview.image_url,');
    expect(page).toContain('onClose={() => setImagePreview(null)}');
  });

  it('opens it from the list thumbnail, the read-only image and the Edit image', () => {
    expect(row).toContain('onClick={(e) => { e.stopPropagation(); setImagePreview(member); }}');
    expect(readOnly).toContain('<MemberImagePreview');
    expect(readOnly).toContain('onOpen={() => setImagePreview(member)}');
    expect(media).toContain('onOpen={() => setImagePreview(editing)}');
    // The Edit control hands its stored image to the same opener.
    expect(field).toContain("onOpen={target.kind === 'immediate' ? onOpen : undefined}");
  });

  it('shows the read-only sections in the order the Edit form renders them', () => {
    const order = (src: string, markers: string[]) => markers.map((m) => {
      const i = src.indexOf(m);
      expect(i, m).toBeGreaterThan(-1);
      return i;
    });
    const readOnlyAt = order(readOnly, [
      "'subsection_personal'", "'subsection_contact'", "t('subsection_profile')", "'section_employment'",
      "t('section_media')", 'renderReadOnlyCenters(', "'section_schedule'", "'section_notes'", "t('section_clerk')",
    ]);
    expect([...readOnlyAt].sort((a, b) => a - b)).toEqual(readOnlyAt);
    const editAt = order(editor, [
      'renderGeneral()', "t('section_employment')", 'renderMedia()', 'renderCenters()',
      "t('section_schedule')", "t('section_notes')", "t('section_clerk')",
    ]);
    expect([...editAt].sort((a, b) => a - b)).toEqual(editAt);
  });

  it('carries the notes the Edit form shows beside its fields', () => {
    expect(readOnly).toContain("t('permissions_note')");
    expect(readOnly).toContain("t('access_note')");
  });

  it('names the open button in every locale', () => {
    for (const code of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(__dirname, `../../locales/base/${code}.json`), 'utf8'));
      expect(messages.staff.image_open, code).toBeTruthy();
    }
  });
});
