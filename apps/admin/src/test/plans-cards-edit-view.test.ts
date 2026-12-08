import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4070 — Edit from a Membership Plan card switches the page to List view and
// opens that plan in its own row, instead of opening it below the card grid.
const SRC = join(__dirname, '..');
const page = readFileSync(join(SRC, 'app/[locale]/plans/page.tsx'), 'utf8');

describe('Plans: Edit from a card (#4070)', () => {
  const body = page.slice(page.indexOf('function openInlineEdit'), page.indexOf('function closeSectionForms'));

  it('switches to List view before opening the editor', () => {
    expect(body).toContain("setViewMode('list')");
    expect(body.indexOf("setViewMode('list')")).toBeLessThan(body.indexOf('setEditingId(plan.id)'));
  });

  it('only switches when the page is not already in List view', () => {
    expect(body).toMatch(/viewMode !== 'list'/);
  });

  it('expands that same plan and brings its row into view', () => {
    expect(body).toContain('setExpanded((prev) => new Set(prev).add(plan.id))');
    expect(body).toContain('plan-row-${plan.id}');
    expect(body).toContain('scrollIntoView');
  });

  it('the card menu Edit item opens the shared inline editor', () => {
    expect(page).toContain("onClick: () => openInlineEdit(plan)");
  });
});
