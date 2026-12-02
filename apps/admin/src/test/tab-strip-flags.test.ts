import { describe, it, expect } from 'vitest';
import { resolveFlaggedTab, visibleFlaggedTabs } from '@/lib/featureFlagAccess';
import { LIBRARY_TABS } from '@/components/goalLibrary/goalProfile';
import { TAX_COMPLIANCE_TABS, TAX_COMPLIANCE_FEATURE_KEY } from '@/app/[locale]/tax-compliance/taxComplianceView';
import { navigationGroups } from '@/config/navigationGroups';
import { featureFlagLabelKey } from '@/lib/featureFlagLabels';

// #3731 stage 3 — the Nutrition Library's and Tax & Compliance's tabs are
// child feature flags, decided by the same ancestor rule as every other tab.
describe('#3731 stage 3 in-page tab flags', () => {
  it('declares each tab under its item\'s flag', () => {
    for (const tab of LIBRARY_TABS) expect(tab.featureKey.startsWith('nutrition.nutrition_library.')).toBe(true);
    for (const tab of TAX_COMPLIANCE_TABS) expect(tab.featureKey).toBe(`${TAX_COMPLIANCE_FEATURE_KEY}.${tab.id}`);
  });

  it('hides a disabled tab and leaves the others', () => {
    const visible = visibleFlaggedTabs(TAX_COMPLIANCE_TABS, { 'system.tax_compliance.history': false }, false);
    expect(visible.map((t) => t.id)).toEqual(['profile', 'configuration', 'e_invoicing', 'credentials']);
  });

  it('hides every tab when the section is off, and an enabled section does not re-enable a disabled tab', () => {
    expect(visibleFlaggedTabs(LIBRARY_TABS, { 'nutrition.nutrition_library': false }, false)).toEqual([]);
    expect(visibleFlaggedTabs(LIBRARY_TABS, { nutrition: false }, false)).toEqual([]);
    const visible = visibleFlaggedTabs(LIBRARY_TABS, { 'nutrition.nutrition_library': true, 'nutrition.nutrition_library.foods': false }, false);
    expect(visible.map((t) => t.id)).toEqual(['nutrition']);
  });

  it('shows every tab to a superadmin acting as themselves', () => {
    expect(visibleFlaggedTabs(LIBRARY_TABS, { 'nutrition.nutrition_library': false }, true)).toHaveLength(2);
  });

  it('resolves the shown tab to the first visible one when the selected tab is off', () => {
    const visible = visibleFlaggedTabs(LIBRARY_TABS, { 'nutrition.nutrition_library.foods': false }, false);
    expect(resolveFlaggedTab('foods', visible)).toBe('nutrition');
    expect(resolveFlaggedTab('foods', [])).toBeNull();
  });

  it('lists both pages\' tabs on the Feature Flags page, named as the strips name them', () => {
    const items = navigationGroups.flatMap((g) => g.items);
    const library = items.find((i) => i.featureKey === 'nutrition.nutrition_library');
    const tax = items.find((i) => i.href === '/{{locale}}/tax-compliance');
    expect(library?.cardTabs?.map((t) => t.featureKey)).toEqual(LIBRARY_TABS.map((t) => t.featureKey));
    expect(tax?.featureKey).toBe(TAX_COMPLIANCE_FEATURE_KEY);
    expect(tax?.cardTabs?.map((t) => t.featureKey)).toEqual(TAX_COMPLIANCE_TABS.map((t) => t.featureKey));
    expect(featureFlagLabelKey('system.tax_compliance.history')).toBe('tax_compliance.tab_history');
    expect(featureFlagLabelKey('nutrition.nutrition_library.foods')).toBe('goal_library.tab_foods');
  });
});
