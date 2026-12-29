import { describe, expect, it } from 'vitest';
import { navigationGroups, navigationParents, filterNavGroups } from '@/config/navigationGroups';
import { buildNavEntries, expandedKeysForPath, parentContainsActivePath, parentExpandedKey, type NavEntry } from '@/lib/navTree';
import { featureFlagHeadings, featureFlagLabelKey, featureFlagNavPosition, isPlannedFeatureFlag } from '@/lib/featureFlagLabels';
import { canAccessModule, AppRole } from '@/config/permissions';

// #1819 — the sidebar groups the administrative modules under Organization.
// Nesting is presentation only: each category keeps its own module and feature
// key, so permissions and flags are decided exactly as before.

// #4850 — Finance (a parent of its own) and Plans, Products & Promotions joined them.
const ORG_CATEGORIES = ['general', 'training', 'nutrition', 'financials', 'system'];
const FINANCE_GROUPS = ['finance_dashboard', 'payments', 'finance_expenses', 'finance_treasury', 'finance_tax'];
const shapeOf = (entries: NavEntry[]): unknown[] => entries.map((e) => (
  e.kind === 'parent' ? { [e.parent.id]: shapeOf(e.children) } : e.group.id
));
const ROLES: AppRole[] = ['admin', 'trainer_performance', 'front_desk', 'accountant', 'nutritionist'];

describe('the Organization hierarchy', () => {
  it('keeps Home, Members and Calendar outside Organization', () => {
    for (const id of ['home', 'membership', 'calendar']) {
      expect(navigationGroups.find((g) => g.id === id)!.parentId, id).toBeUndefined();
    }
  });

  it('lists its own categories under Organization, in order', () => {
    const children = navigationGroups.filter((g) => g.parentId === 'organization').map((g) => g.id);
    expect(children).toEqual(ORG_CATEGORIES);
  });

  it('keeps Settings last, set apart by a hairline', () => {
    const children = navigationGroups.filter((g) => g.parentId === 'organization');
    expect(children[children.length - 1].id).toBe('system');
    expect(children.filter((g) => g.nestedSeparatorAbove).map((g) => g.id)).toEqual(['system']);
  });

  it('nests Finance and Plans, Products & Promotions inside Organization, once each', () => {
    const entries = buildNavEntries(filterNavGroups(navigationGroups, 'superadmin', {}), navigationParents);
    // Finance Dashboard and Treasury & Reporting hold planned sections only.
    expect(shapeOf(entries)).toEqual([
      'home', 'membership', 'calendar',
      { organization: ['general', 'training', 'nutrition', { finance: ['payments', 'finance_expenses', 'finance_tax'] }, 'financials', 'system'] },
      'cordel',
    ]);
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

  it('keeps Plans, Products & Promotions beside Finance, without Taxes', () => {
    expect(byId('financials').parentId).toBe('organization');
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

  it('puts the Finance groups under Organization, then Finance, on the Feature Flags page', () => {
    for (const id of FINANCE_GROUPS) {
      expect(featureFlagNavPosition(byId(id).featureKey!).parentLabelKeys, id).toEqual(['nav.groups.organization', 'nav.groups.finance']);
    }
    expect(featureFlagNavPosition('financials').parentLabelKeys).toEqual(['nav.groups.organization']);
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
    const flags = Object.fromEntries([...ORG_CATEGORIES, ...FINANCE_GROUPS].map((id) => [navigationGroups.find((g) => g.id === id)!.featureKey!, false]));
    const entries = buildNavEntries(filterNavGroups(navigationGroups, 'admin', flags), navigationParents);
    expect(entries.some((e) => e.kind === 'parent' && e.parent.id === 'organization')).toBe(false);
  });

  it('turning one of the two sections off leaves the other, and the rest of Organization', () => {
    const organization = (flags: Record<string, boolean>) => {
      const entries = buildNavEntries(filterNavGroups(navigationGroups, 'admin', flags), navigationParents);
      return shapeOf(entries).find((e) => typeof e === 'object') as { organization: unknown[] };
    };
    const finance = { finance: ['payments', 'finance_expenses', 'finance_tax'] };
    expect(organization({ financials: false })).toEqual({ organization: ['general', 'training', 'nutrition', finance, 'system'] });
    expect(organization(Object.fromEntries(FINANCE_GROUPS.map((id) => [navigationGroups.find((g) => g.id === id)!.featureKey!, false]))))
      .toEqual({ organization: ['general', 'training', 'nutrition', 'financials', 'system'] });
    // The `organization` flag still gates General alone.
    expect(organization({ organization: false })).toEqual({ organization: ['training', 'nutrition', finance, 'financials', 'system'] });
  });

  it('an unknown parent id leaves the group first-level instead of dropping it', () => {
    const entries = buildNavEntries([{ ...navigationGroups[1], parentId: 'nope' }], navigationParents);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe('group');
  });
});

describe('active route expansion', () => {
  const resolved = navigationGroups.map((g) => ({
    ...g,
    items: g.items.map((i) => ({ ...i, href: i.href.replace('{{locale}}', 'en') })),
  }));

  it('opens Organization and the category holding the page', () => {
    expect(expandedKeysForPath(resolved, navigationParents, '/en/exercises')).toEqual(['training', parentExpandedKey('organization')]);
    expect(expandedKeysForPath(resolved, navigationParents, '/en/themes')).toEqual(['system', parentExpandedKey('organization')]);
    expect(expandedKeysForPath(resolved, navigationParents, '/en/financials/taxes')).toEqual(['finance_tax', parentExpandedKey('organization'), parentExpandedKey('finance')]);
    expect(expandedKeysForPath(resolved, navigationParents, '/en/plans')).toEqual(['financials', parentExpandedKey('organization')]);
  });

  it('opens nothing for a page outside Organization', () => {
    expect(expandedKeysForPath(resolved, navigationParents, '/en/members')).toEqual(['membership']);
    expect(expandedKeysForPath(resolved, navigationParents, '/en/home')).toEqual(['home']);
  });

  it('reports the active page for the collapsed Organization icon', () => {
    const [entry] = buildNavEntries(resolved.filter((g) => g.parentId), navigationParents);
    const org = entry.kind === 'parent' ? entry.children : [];
    expect(parentContainsActivePath(org, '/en/staff')).toBe(true);
    expect(parentContainsActivePath(org, '/en/payments/invoices')).toBe(true);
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
    expect(featureFlagNavPosition('membership').parentLabelKeys).toEqual([]);
    expect(featureFlagNavPosition('training').parentLabelKeys).toEqual(['nav.groups.organization']);
    expect(featureFlagNavPosition('membership').order).toBeLessThan(featureFlagNavPosition('training').order);
    expect(featureFlagNavPosition('training').order).toBeLessThan(featureFlagNavPosition('system').order);
    expect(featureFlagNavPosition('member_web').parentLabelKeys).toEqual([]);
  });

  it('prints each heading once, Finance one level inside Organization (#4850)', () => {
    const roots = navigationGroups.filter((g) => g.featureKey).map((g) => featureFlagNavPosition(g.featureKey!).parentLabelKeys);
    const headings = roots.flatMap((labels, i) => featureFlagHeadings(roots[i - 1] ?? [], labels));
    expect(headings).toEqual([
      { labelKey: 'nav.groups.organization', depth: 0 },
      { labelKey: 'nav.groups.finance', depth: 1 },
    ]);
  });
});
