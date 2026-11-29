import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { inlineNewTemplatePayload } from '../app/[locale]/workout-templates/InlineNewTemplateRow';

// #3567 — Cordel's Base Workout Templates create inline, through the very row
// the gym's own list uses: Name + Description, Save + Cancel, no modal.

const APP = join(__dirname, '..', 'app', '[locale]');
const gymPage = readFileSync(join(APP, 'workout-templates', 'page.tsx'), 'utf-8');
const basePage = readFileSync(join(APP, 'cordel', 'workout-templates', 'page.tsx'), 'utf-8');
const row = readFileSync(join(APP, 'workout-templates', 'InlineNewTemplateRow.tsx'), 'utf-8');

describe('inlineNewTemplatePayload', () => {
  it('trims the name and sends a blank description as null', () => {
    expect(inlineNewTemplatePayload({ name: '  Full Body ', description: '   ' })).toEqual({ name: 'Full Body', description: null });
    expect(inlineNewTemplatePayload({ name: 'A', description: ' Legs ' })).toEqual({ name: 'A', description: 'Legs' });
  });
});

describe('one inline creation row for both lists', () => {
  it('is rendered by both pages from the shared module', () => {
    for (const page of [gymPage, basePage]) {
      expect(page).toContain('useInlineNewTemplate(');
      expect(page).toContain('{inlineNew.row}');
    }
  });

  it('the Base page no longer opens a creation modal', () => {
    expect(basePage).not.toContain('CrudModal');
    expect(basePage).not.toContain('base_modal_add');
  });

  it('a Base template is created Active with no notes', () => {
    expect(basePage).toMatch(/status: 'active', notes: null/);
    expect(basePage).toContain("'/platform/workout-templates'");
  });

  it('the row holds Name and Description only, and names no endpoint', () => {
    expect(row).toContain("t('label_name')");
    expect(row).toContain("t('label_description')");
    expect(row).not.toContain("label_status");
    expect(row).not.toContain("label_notes_for_member");
    expect(row).not.toContain('apiFetch');
    expect(row).not.toMatch(/<select|<textarea/);
  });
});
