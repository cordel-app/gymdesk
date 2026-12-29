import { describe, expect, it } from 'vitest';
import { navigationGroups, navigationParents, filterNavGroups } from '@/config/navigationGroups';
import { buildNavEntries, expandedKeysForPath, parentContainsActivePath, parentExpandedKey } from '@/lib/navTree';
import { featureFlagLabelKey, featureFlagNavPosition, isPlannedFeatureFlag } from '@/lib/featureFlagLabels';
import { canAccessModule, AppRole } from '@/config/permissions';

// #1819 — the sidebar groups the administrative modules under Organization.
// Nesting is presentation only: each category keeps its own module and feature
// key, so permissions and flags are decided exactly as before.

const ORG_CATEGORIES = ['general', 'training', 'nutrition', 'system'];
const FINANCE_GROUPS = ['finance_dashboard', 'payments', 'finance_expenses', 'finance_treasury', 'finance_tax'];
const ROLES: AppRole[] = ['admin', 'trainer_performance', 'front_desk', 'accountant', 'nutritionist'];

describe('the Organization hierarchy', () => {
  it('keeps Home, Members and Calendar outside Organization', () => {
    for (const id of ['home', 'membership', 'calendar']) {
      expect(navigationGroups.find((g) => g.id === id)!.parentId, id).toBeUndefined();
    }
  });

  it('lists the four categories under Organization, in order', () => {
    const children = navigationGroups.filter((g) => g.parentId === 'organization').map((g) => g.id);
    expect(children).toEqual(ORG_CATEGORIES);
  });

  it('keeps Settings last, set apart by a hairline', () => {
    const children = navigationGroups.filter((g) => g.parentId === 'organization');
    expect(children[children.length - 1].id).toBe('system');
    expect(children.filter((g) => g.nestedSeparatorAbove).map((g) => g.id)).toEqual(['system']);
  });

  it('places the Organization entry where its first category was', () => {
    const entries = buildNavEntries(filterNavGroups(navigationGroups, 'superadmin', {}), navigationParents);
    const shape = entries.map((e) => (e.kind === 'parent' ? `parent:${e.parent.id}` : e.group.id));
    expect(shape).toEqual(['home', 'membership', 'calendar', 'parent:organization', 'parent:finance', 'financials', 'cordel']);
  });

  it('does not change a category\'s module or feature key', () => {
    const byId = (id: string) => navigationGroups.find((g) => g.id === id)!;
    expect(byId('general')).toMatchObject({ module: 'ORGANIZATION', featureKey: 'organization' });
    expect(byId('training')).toMatchObject({ module: 'TRAINING', featureKey: 'training' });
    expect(byId('nutrition')).toMatchObject({ module: 'NUTRITION', featureKey: 'nutrition' });
    expect(byId('payments')).toMatchObject({ module: 'PAYMENTS', featureKey: 'payments' });
    expect(byId('financials')).toMatchObject({ module: 'FINANCIALS', featureKey: 'financials' });
    expect(byId('system')).toMatchObject({ module: 'SYSTEM', featureKey: 'system' });
  });

  it('keeps every page route reachable exactly once', () => {
    const hrefs = navigationGroups.flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

describe('Finance and Plans, Products & Promotions (#4828)', () => {
  const byId = (id: string) => navigationGroups.find((g) => g.id === id)!;
  const itemKeys = (id: string) => byId(id).items.map((i) => i.labelKey.replace('nav.', ''));

  it('lists the Finance groups in order, each with its sections', () => {
    expect(navigationGroups.filter((g) => g.parentId === 'finance').map((g) => g.id)).toEqual(FINANCE_GROUPS);
    expect(itemKeys('payments')).toEqual(['dashboard', 'billing_events', 'purchases', 'invoices']);
    expect(itemKeys('finance_expenses')).toEqual(['suppliers', 'expenses', 'supplier_invoices']);
    expect(itemKeys('finance_treasury')).toEqual(['bank_accounts', 'reconciliation', 'financial_reports']);
    expect(itemKeys('finance_tax')).toEqual(['taxes', 'tax_reports', 'verifactu']);
  });

  it('keeps Plans, Products & Promotions first-level, without Taxes', () => {
    expect(byId('financials').parentId).toBeUndefined();
    expect(itemKeys('financials')).toEqual(['dashboard', 'plans', 'promotions', 'products', 'assigned_plans']);
  });

  it('shows a section with no page to nobody, whatever its flag says', () => {
    const on = Object.fromEntries(navigationGroups.flatMap((g) => g.items).filter((i) => i.featureKey).map((i) => [i.featureKey!, true]));
    for (const role of [...ROLES, 'superadmin'] as const) {
      const items = filterNavGroups(navigationGroups, role, on).flatMap((g) => g.items);
      expect(items.some((i) => i.planned), role).toBe(false);
    }
    expect(isPlannedFeatureFlag('finance.treasury')).toBe(true);
    expect(isPlannedFeatureFlag('finance.expenses')).toBe(false);
    expect(isPlannedFeatureFlag('finance.expenses.expenses')).toBe(false);
    expect(isPlannedFeatureFlag('finance.expenses.suppliers')).toBe(false);
    expect(isPlannedFeatureFlag('finance.tax.tax_reports')).toBe(true);
    expect(isPlannedFeatureFlag('finance.tax')).toBe(false);
    expect(isPlannedFeatureFlag('payments')).toBe(false);
  });

  it('hides Taxes with its group and keeps it when Plans & Products is off', () => {
    const ids = (flags: Record<string, boolean>) => filterNavGroups(navigationGroups, 'admin', flags).map((g) => g.id);
    expect(ids({ 'finance.tax': false })).not.toContain('finance_tax');
    expect(ids({ 'finance.tax.taxes': false })).not.toContain('finance_tax');
    expect(ids({ financials: false })).toContain('finance_tax');
  });

  it('puts the Finance groups under the Finance heading of the Feature Flags page', () => {
    for (const id of FINANCE_GROUPS) {
      expect(featureFlagNavPosition(byId(id).featureKey!).parentLabelKey, id).toBe('nav.groups.finance');
    }
    expect(featureFlagNavPosition('financials').parentLabelKey).toBeNull();
  });
});

describe('permissions and flags still decide visibility', () => {
  for (const role of ROLES) {
    it(`${role}: a category shows exactly when its module is readable`, () => {
      const visible = new Set(filterNavGroups(navigationGroups, role, {}).map((g) => g.id));
      // A group of sections with no page yet is shown to nobody (#4828).
      for (const g of navigationGroups.filter((x) => x.parentId && x.items.some((i) => !i.planned))) {
        expect(visible.has(g.id), `${role} → ${g.id}`).toBe(canAccessModule(role, g.module!));
      }
    });
  }

  it('a disabled flag hides its category and only that category', () => {
    const groups = filterNavGroups(navigationGroups, 'admin', { training: false });
    const ids = groups.map((g) => g.id);
    expect(ids).not.toContain('training');
    for (const id of ['general', 'nutrition', 'payments', 'financials', 'system']) expect(ids).toContain(id);
  });

  it('shows no Organization entry when no category is visible', () => {
    const flags = Object.fromEntries(ORG_CATEGORIES.map((id) => [navigationGroups.find((g) => g.id === id)!.featureKey!, false]));
    const entries = buildNavEntries(filterNavGroups(navigationGroups, 'admin', flags), navigationParents);
    expect(entries.some((e) => e.kind === 'parent' && e.parent.id === 'organization')).toBe(false);
  });

  it('an unknown parent id leaves the group first-level instead of dropping it', () => {
    const entries = buildNavEntries([{ ...navigationGroups[1], parentId: 'nope' }], navigationParents);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe('group');
  });
});

describe('active route expansion', () => {
  const resolved = navigationGroups.map((g) => ({
    id: g.id,
    parentId: g.parentId,
    items: g.items.map((i) => ({ ...i, href: i.href.replace('{{locale}}', 'en') })),
  }));

  it('opens Organization and the category holding the page', () => {
    expect(expandedKeysForPath(resolved, '/en/exercises')).toEqual(['training', parentExpandedKey('organization')]);
    expect(expandedKeysForPath(resolved, '/en/themes')).toEqual(['system', parentExpandedKey('organization')]);
    expect(expandedKeysForPath(resolved, '/en/financials/taxes')).toEqual(['finance_tax', parentExpandedKey('finance')]);
    expect(expandedKeysForPath(resolved, '/en/plans')).toEqual(['financials']);
  });

  it('opens nothing for a page outside Organization', () => {
    expect(expandedKeysForPath(resolved, '/en/members')).toEqual(['membership']);
    expect(expandedKeysForPath(resolved, '/en/home')).toEqual(['home']);
  });

  it('reports the active page for the collapsed Organization icon', () => {
    const org = resolved.filter((g) => g.parentId === 'organization');
    expect(parentContainsActivePath(org, '/en/staff')).toBe(true);
    expect(parentContainsActivePath(org, '/en/members')).toBe(false);
  });
});

describe('the Feature Flags page follows the hierarchy', () => {
  it('keeps every flag identifier and labels `organization` as Organization', () => {
    expect(featureFlagLabelKey('organization')).toBe('nav.groups.organization');
    expect(featureFlagLabelKey('organization.staff')).toBe('nav.staff');
    expect(featureFlagLabelKey('payments')).toBe('nav.groups.payments');
  });

  it('orders roots by the sidebar and names the parent of the nested ones', () => {
    expect(featureFlagNavPosition('membership').parentLabelKey).toBeNull();
    expect(featureFlagNavPosition('training').parentLabelKey).toBe('nav.groups.organization');
    expect(featureFlagNavPosition('membership').order).toBeLessThan(featureFlagNavPosition('training').order);
    expect(featureFlagNavPosition('training').order).toBeLessThan(featureFlagNavPosition('system').order);
    expect(featureFlagNavPosition('member_web').parentLabelKey).toBeNull();
  });
});
