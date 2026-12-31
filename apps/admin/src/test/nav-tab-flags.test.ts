import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { navigationGroups, filterNavGroups, visibleNavTabs, allNavTabs } from '../config/navigationGroups';
import { isFeatureFlagOn } from '../lib/featureFlagAccess';
import { featureFlagLabelKey, compareFeatureFlagSiblings } from '../lib/featureFlagLabels';

const SRC = join(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(SRC, ...p), 'utf8');
const calendarTabs = navigationGroups.find((g) => g.id === 'calendar')!.items[0].tabs!;

describe('#3731 isFeatureFlagOn (the API\'s ancestor rule)', () => {
  it('treats a key with no row as enabled', () => {
    expect(isFeatureFlagOn({}, 'calendar.activities')).toBe(true);
  });
  it('a disabled parent disables every tab', () => {
    expect(isFeatureFlagOn({ calendar: false, 'calendar.activities': true }, 'calendar.activities')).toBe(false);
  });
  it('an enabled parent does not override a disabled tab', () => {
    expect(isFeatureFlagOn({ calendar: true, 'calendar.activities': false }, 'calendar.activities')).toBe(false);
  });
  it('tabs are independent of each other', () => {
    const flags = { 'calendar.calendar': false };
    expect(isFeatureFlagOn(flags, 'calendar.calendar')).toBe(false);
    expect(isFeatureFlagOn(flags, 'calendar.activities')).toBe(true);
    expect(isFeatureFlagOn(flags, 'calendar.operating_hours')).toBe(true);
  });
});

describe('#3731 visibleNavTabs', () => {
  it('hides only the tab whose flag is off', () => {
    const ids = visibleNavTabs(calendarTabs, 'admin', { 'calendar.activities': false }).map((t) => t.id);
    expect(ids).toEqual(['calendar', 'operating_hours']);
  });
  it('hides a tab whose module the role cannot read', () => {
    // The accountant has no ORGANIZATION access, which Activities requires.
    expect(visibleNavTabs(calendarTabs, 'accountant', {}).map((t) => t.id)).not.toContain('activities');
  });
  it('shows every tab to a superadmin acting as themselves', () => {
    expect(visibleNavTabs(calendarTabs, 'superadmin', { 'calendar.activities': false })).toHaveLength(3);
  });
});

describe('#3731 the sidebar follows the tab flags', () => {
  it('keeps the Calendar entry when only the Calendar tab is off, linking to the first enabled tab', () => {
    const groups = filterNavGroups(navigationGroups, 'admin', { 'calendar.calendar': false });
    const item = groups.find((g) => g.id === 'calendar')!.items[0];
    expect(item.href).toBe('/{{locale}}/activity-types');
  });
  it('drops the Calendar entry when every tab is off', () => {
    const groups = filterNavGroups(navigationGroups, 'admin', {
      'calendar.calendar': false, 'calendar.activities': false, 'calendar.operating_hours': false,
    });
    expect(groups.find((g) => g.id === 'calendar')).toBeUndefined();
  });
  it('leaves the entry untouched when every tab is on', () => {
    const groups = filterNavGroups(navigationGroups, 'admin', {});
    expect(groups.find((g) => g.id === 'calendar')!.items[0].href).toBe('/{{locale}}/calendar');
  });
});

describe('#3731 every declared tab is a labelled flag', () => {
  it('names each tab flag as its tab strip does', () => {
    // By the name on screen: Assigned Staff is also a tab of the Member card, with that card's label key (#4840).
    for (const code of ['en', 'es', 'ca']) {
      const messages = JSON.parse(read('..', 'locales', 'base', `${code}.json`));
      const name = (key: string) => key.split('.').reduce((at, part) => at?.[part], messages);
      for (const tab of allNavTabs()) {
        expect(name(tab.labelKey), `${code} ${tab.labelKey}`).toBeTruthy();
        expect(name(featureFlagLabelKey(tab.featureKey)!), `${code} ${tab.featureKey}`).toBe(name(tab.labelKey));
      }
    }
  });
  it('orders the tab flags as the strip does', () => {
    const keys = calendarTabs.map((t) => t.featureKey);
    expect([...keys].reverse().sort(compareFeatureFlagSiblings)).toEqual(keys);
  });
  it('every tab key is a child of its section', () => {
    for (const group of navigationGroups) {
      for (const item of group.items) {
        for (const tab of item.tabs ?? []) {
          expect(tab.featureKey.startsWith(`${group.featureKey}.`)).toBe(true);
        }
      }
    }
  });
});

describe('#3731 a tab reached by URL is guarded by its own flag', () => {
  it('guards each Calendar tab route', () => {
    expect(read('app', '[locale]', 'calendar', 'page.tsx')).toContain('<FeatureRouteGuard featureKey="calendar.calendar">');
    expect(read('app', '[locale]', 'activity-types', 'layout.tsx')).toContain('featureKey="calendar.activities"');
    expect(read('app', '[locale]', 'calendar', 'operating-hours', 'layout.tsx')).toContain('featureKey="calendar.operating_hours"');
  });
});
