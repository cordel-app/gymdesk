import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { orderContextMenuItems, type ContextMenuItemKind } from '../components/ContextMenu';

// #802 — the Professional Services context menu (⋮) orders its actions
// Duplicate → Deactivate → … → Details, and Deactivate carries the shared
// destructive style.
//
// #4257 — Activate and Deactivate left the menu: the status is the expanded
// card's top-right StatusToggle, persisted through the same activate/deactivate
// routes. The assertions below pin that.
//
// The ticket describes the menu it saw as "Details / Deactivate / Duplicate",
// which is exactly what a **System** professional service renders, since Edit and
// Delete are hidden for those rows. So the three named actions are pinned to
// fixed positions — Duplicate first, Deactivate second, Details last — and Edit
// and Delete keep their existing behaviour in the slots between them. For a
// System row that collapses to exactly Duplicate / Deactivate / Details.
//
// The styling reuses ContextMenu's own `danger` flag (the red `#c0392b` that
// Delete already uses) rather than a per-page colour, per §4 and §8. Activate
// occupies the same slot but is not destructive, so it stays unstyled.
//
// This is a source scan: apps/admin has no component-test harness, so the page
// is parsed as text in the same style as included-services-removed.test.ts.

// #2110: the menu lives in the one shared renderer both pages use.
const PAGE = join(__dirname, '..', 'components', 'professionalServices', 'ProfessionalServicesView.tsx');
const CONTEXT_MENU = join(__dirname, '..', 'components', 'ContextMenu.tsx');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const LOCALE_CODES = ['en', 'es', 'ca'] as const;

/** The page's own comments name the actions and the ticket, so scans run stripped. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const pageSrc = readFileSync(PAGE, 'utf-8');
const page = stripComments(pageSrc);
const contextMenuSrc = readFileSync(CONTEXT_MENU, 'utf-8');

/** The `menuItems: ContextMenuItem[] = [ … ];` literal, comments stripped. */
function menuItemsBlock(): string {
  const start = page.indexOf('const menuItems: ContextMenuItem[] = [');
  expect(start, 'the page declares a menuItems array').toBeGreaterThan(-1);
  const end = page.indexOf('];', start);
  expect(end, 'the menuItems array is closed').toBeGreaterThan(start);
  return page.slice(start, end + 2);
}

/** Positions of each `t('<key>')` label inside the menu literal, in source order. */
function labelOrder(block: string): string[] {
  return [...block.matchAll(/label:\s*t\('([a-z_]+)'\)/g)].map((m) => m[1]);
}

const block = menuItemsBlock();
const order = labelOrder(block);

/** Each `label: t('<key>')` of the literal with the `kind` it carries, if any. */
function labelledItems(src: string): { key: string; kind?: ContextMenuItemKind }[] {
  return [...src.matchAll(/(?:kind: '(edit|delete|details)' as const, )?label: t\('([a-z_]+)'\)/g)]
    .map((m) => ({ key: m[2], kind: m[1] as ContextMenuItemKind | undefined }));
}

/** What the shared menu displays: the declared items through its one ordering rule. */
function displayed(items: { key: string; kind?: ContextMenuItemKind }[]): string[] {
  return orderContextMenuItems(items).map((i) => i.key);
}

describe('#802/#3347 Professional Services context menu — ordering', () => {
  it('declares exactly the existing actions, and no new one', () => {
    expect([...order].sort()).toEqual(
      ['delete', 'details', 'duplicate', 'edit', 'update_system_data'].sort(),
    );
  });

  it('tags Edit, Delete and Details for the shared ordering', () => {
    const kinds = Object.fromEntries(labelledItems(block).map((i) => [i.key, i.kind]));
    expect(kinds.edit).toBe('edit');
    expect(kinds.delete).toBe('delete');
    expect(kinds.details).toBe('details');
    for (const key of ['duplicate', 'update_system_data']) expect(kinds[key]).toBeUndefined();
  });

  it('displays Edit first, Duplicate next, then Delete, then Details', () => {
    expect(displayed(labelledItems(block))).toEqual(
      ['edit', 'duplicate', 'update_system_data', 'delete', 'details'],
    );
  });

  it('leaves a System professional service with exactly Duplicate / Details', () => {
    // Edit and Delete are the only two gated on !isSystem, so dropping them is
    // what a System row renders.
    const systemGated = [...block.matchAll(/\.\.\.\(!isSystem \? \[\{ kind: '[a-z]+' as const, label: t\('([a-z_]+)'\)/g)]
      .map((m) => m[1]);
    expect(systemGated.sort()).toEqual(['delete', 'edit']);
    const rest = labelledItems(block).filter((i) => !systemGated.includes(i.key) && i.key !== 'update_system_data');
    expect(displayed(rest)).toEqual(['duplicate', 'details']);
  });
});

describe('#802 Professional Services context menu — destructive styling', () => {
  it('keeps Delete marked as danger, and marks nothing else', () => {
    expect(block).toMatch(/label: t\('delete'\)[^}]*danger: true/);
    expect((block.match(/danger: true/g) ?? []).length).toBe(1);
    for (const key of ['duplicate', 'edit', 'details']) {
      const from = block.slice(block.indexOf(`t('${key}')`));
      expect(from.slice(0, from.indexOf('}'))).not.toContain('danger');
    }
  });

  it('reuses the shared destructive colour instead of hard-coding one in the page', () => {
    // The red lives in ContextMenu, driven by the `danger` flag (§4, §8) — and
    // since #1070 it reads `formChrome`'s `alertTextColor`, the one place the
    // app's red is spelled, rather than repeating the hex. The page's own
    // error-text colour is unrelated, so the scan is scoped to the menu's own
    // colour decision and to the `<ContextMenu … />` usage.
    expect(contextMenuSrc).toContain('item.danger ? alertTextColor');
    expect(contextMenuSrc).toContain("import { alertTextColor } from './formChrome';");
    expect(contextMenuSrc).not.toMatch(/#c0392b/);
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,6}|color:|style:/);
    const usage = page.slice(page.indexOf('<ContextMenu items={menuItems}'));
    expect(usage.slice(0, usage.indexOf('/>'))).not.toMatch(/#[0-9a-fA-F]{3,6}|style=/);
  });

  it('does not communicate the action by colour alone', () => {
    // The label is a real translated string and the item stays a role="menuitem"
    // button, so colour is decoration on top of both (§9).
    expect(block).toContain("label: t('delete')");
    expect(contextMenuSrc).toContain('role="menuitem"');
  });
});

describe('#802 Professional Services context menu — behaviour is unchanged', () => {
  it('keeps each action wired to the same handler', () => {
    expect(block).toMatch(/t\('duplicate'\), onClick: \(\) => handleDuplicate\(item\)/);
    expect(block).toMatch(/t\('edit'\), onClick: \(\) => openEdit\(item\)/);
    expect(block).toMatch(/t\('delete'\), onClick: \(\) => setDeleting\(item\)/);
    expect(block).toMatch(/t\('details'\), onClick: \(\) => setDetails\(item\)/);
  });

  it('keeps each write action gated on canWrite with the read-only tooltip', () => {
    for (const key of ['duplicate', 'edit', 'delete']) {
      const from = block.slice(block.indexOf(`t('${key}')`));
      const item = from.slice(0, from.indexOf('}'));
      expect(item, `${key} stays gated`).toContain('disabled: !canWrite');
      expect(item, `${key} keeps its tooltip`).toContain('title: readOnlyTitle');
    }
  });

  it('leaves Details ungated, as a read action', () => {
    const from = block.slice(block.indexOf("t('details')"));
    expect(from.slice(0, from.indexOf('}'))).not.toContain('canWrite');
  });

  it('calls the same endpoints', () => {
    expect(page).toContain('`${cfg.apiRoot}/${item.id}/${verb}`, { method: \'POST\' }');
    expect(page).toContain("action(item, 'duplicate')");
    expect(page).toContain("`${cfg.apiRoot}/${item.id}/${next === 'active' ? 'activate' : 'deactivate'}`, { method: 'POST' }");
  });
});

describe('#4257 Professional Services status — the top-right toggle', () => {
  it('draws the shared StatusToggle in both halves of the card', () => {
    expect(pageSrc).toMatch(/import \{ StatusToggle \} from '@\/components\/StatusToggle'/);
    const expanded = page.slice(page.indexOf('function renderExpanded('));
    expect(expanded.slice(0, expanded.indexOf('function renderCardHeader('))).toContain('renderStatusToggle(item)');
    const editor = page.slice(page.indexOf('function renderEditor('));
    expect(editor.slice(0, editor.indexOf('function renderStatusToggle('))).toContain('item && renderStatusToggle(item)');
  });

  it('draws no toggle for a Base service, which has no status', () => {
    expect(page).toContain('if (!cfg.hasStatus || !item.status) return null;');
  });

  it('keeps the toggle gated on canWrite with the read-only tooltip', () => {
    const toggle = page.slice(page.indexOf('<StatusToggle'));
    const item = toggle.slice(0, toggle.indexOf('/>'));
    expect(item).toContain('disabled={!canWrite');
    expect(item).toContain('title={!canWrite ? readOnlyTitle : undefined}');
  });

  it('still opens the existing Details modal, with its View Audit Log button', () => {
    expect(page).toContain('open={details !== null}');
    expect(page).toContain('entityType="professional_service"');
  });

  it('uses the shared ContextMenu rather than a page-local menu', () => {
    expect(pageSrc).toMatch(/import \{[^}]*ContextMenu[^}]*\} from '.*ContextMenu'/);
    expect(page).toContain('<ContextMenu items={menuItems}');
    expect(page).not.toContain('role="menu"');
  });
});

describe('#802 Professional Services context menu — labels', () => {
  it('keeps every action label in all three locales', () => {
    for (const code of LOCALE_CODES) {
      const messages = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
      const ns = messages['professional_services'] as Record<string, unknown>;
      for (const key of ['duplicate', 'edit', 'delete', 'details']) {
        expect(typeof ns[key], `${code}.professional_services.${key}`).toBe('string');
        expect((ns[key] as string).length).toBeGreaterThan(0);
      }
    }
  });
});
