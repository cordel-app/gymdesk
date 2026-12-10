import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4257 stage 1 — Spaces and Taxes draw their Status as the expanded card's
// top-right StatusToggle (the #4016/#4063 pattern), in both halves of the card,
// with no Status dropdown left in the Edit form and no Activate / Deactivate in
// the ⋮ menu. Centers and Professional Services are pinned by their own tests
// (centers-inline-edit, professional-services-context-menu). Source scans, as
// apps/admin has no component-test harness.

const APP = join(__dirname, '..', 'app', '[locale]');

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function source(rel: string): string {
  return stripComments(readFileSync(join(APP, rel), 'utf-8'));
}

function between(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  expect(start, `found ${from}`).toBeGreaterThan(-1);
  const end = src.indexOf(to, start + from.length);
  expect(end, `found ${to} after ${from}`).toBeGreaterThan(start);
  return src.slice(start, end);
}

function menuBlock(src: string): string {
  return between(src, 'const menuItems: ContextMenuItem[] = [', '];');
}

describe('#4257 Spaces — Status is the top-right toggle', () => {
  const page = source('spaces/page.tsx');

  it('draws the shared StatusToggle in both halves of the card', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect((page.match(/\{renderStatusToggle\(space\)\}/g) ?? []).length).toBe(2);
  });

  it('has no Status dropdown left in the Edit form, and no Status row in the read-only view', () => {
    expect(page).not.toContain('status: e.target.value');
    expect(page).not.toContain("<DetailRow label={t('label_status')} value={tStatus(space.status)} />");
  });

  it('sets the draft in Edit mode and persists a status-only PUT on the read-only card', () => {
    const handler = between(page, 'async function handleStatusChange(', 'function renderStatusToggle(');
    expect(handler).toContain('if (editingId === space.id) { setEditForm((f) => ({ ...f, status: next })); return; }');
    expect(handler).toContain("apiFetch(`/spaces/${space.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
  });

  it('keeps the toggle gated on canWrite with the read-only tooltip', () => {
    const toggle = between(page, '<StatusToggle', '/>');
    expect(toggle).toContain('disabled={!canWrite');
    expect(toggle).toContain('title={!canWrite ? readOnlyTitle : undefined}');
  });
});

describe('#4257 Taxes — Status is the top-right toggle', () => {
  const page = source('financials/taxes/page.tsx');

  it('draws the shared StatusToggle in both halves of the card', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect((page.match(/\{renderStatusToggle\(item\)\}/g) ?? []).length).toBe(2);
  });

  it('removes Activate and Deactivate from the ⋮ menu, keeping Set default', () => {
    const block = menuBlock(page);
    expect(block).not.toContain("t('activate')");
    expect(block).not.toContain("t('deactivate')");
    expect(block).toContain("t('set_default')");
  });

  it('has no Status dropdown left in the Edit form', () => {
    expect(page).not.toContain('status: e.target.value as TaxStatus');
  });

  it('persists through the existing activate / deactivate routes on the read-only card', () => {
    const handler = between(page, 'async function handleStatusChange(', 'function renderStatusToggle(');
    expect(handler).toContain('if (editingId === item.id)');
    expect(handler).toContain('await handleActivate(item)');
    expect(handler).toContain('await handleDeactivate(item)');
  });

  it('never lets the default rate be switched to Inactive, saying why (#3615)', () => {
    const toggle = between(page, 'function renderStatusToggle(', 'async function handleDelete(');
    expect(toggle).toContain("s === 'inactive' && isDefault ? { disabled: true, title: t('error_default_inactive') } : {}");
  });
});
