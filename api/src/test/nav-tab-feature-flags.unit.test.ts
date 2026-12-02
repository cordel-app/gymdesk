/**
 * #3731 — every navigation section, item and tab the Admin app gates on a
 * feature flag has that flag seeded, so the Feature Flags page (which lists the
 * `feature_flags` rows) cannot silently omit one. In the API suite because CI
 * runs `npm test` in `api/` only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..', '..');
const NAV = readFileSync(join(ROOT, 'apps', 'admin', 'src', 'config', 'navigationGroups.ts'), 'utf8');
const MIGRATIONS_DIR = join(ROOT, 'api', 'src', 'infra', 'migrations');
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
  .join('\n');
const APP = readFileSync(join(ROOT, 'api', 'src', 'app.ts'), 'utf8');
const MEMBER_TABS_SRC = readFileSync(join(ROOT, 'apps', 'admin', 'src', 'app', '[locale]', 'members', 'memberTabs.ts'), 'utf8');
const memberTabIds = [...MEMBER_TABS_SRC.slice(MEMBER_TABS_SRC.indexOf('MEMBER_TAB_IDS = ['), MEMBER_TABS_SRC.indexOf('] as const;')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
const memberTabKeys = [...MEMBER_TABS_SRC.matchAll(/featureKey: '([a-z_.]+)'/g)].map((m) => m[1]);

const navFeatureKeys = [...new Set([...NAV.matchAll(/featureKey: '([a-z_.]+)'/g)].map((m) => m[1]))];
const navTabKeys = [...NAV.matchAll(/\{ id: '[a-z_]+', href: '[^']+', labelKey: '[^']+', featureKey: '([a-z_.]+)'/g)].map((m) => m[1]);

describe('#3731 navigation-to-flags completeness', () => {
  it('finds the navigation keys and the Calendar tabs', () => {
    expect(navFeatureKeys.length).toBeGreaterThan(20);
    expect(navTabKeys).toEqual(['calendar.calendar', 'calendar.activities', 'calendar.operating_hours']);
  });

  it('seeds every flag the navigation gates on', () => {
    const missing = navFeatureKeys.filter((key) => !MIGRATIONS.includes(`'${key}'`));
    expect(missing).toEqual([]);
  });

  it('#3731 stage 2: every Member card tab declares its own child flag of membership.members', () => {
    expect(memberTabIds.length).toBeGreaterThan(5);
    expect(memberTabKeys).toEqual(memberTabIds.map((id) => `membership.members.${id}`));
  });

  it('#3731 stage 2: seeds every Member card tab flag', () => {
    const missing = memberTabKeys.filter((key) => !MIGRATIONS.includes(`'${key}'`));
    expect(missing).toEqual([]);
  });

  it('#3731 stage 2: gates the Member card routes only a tab reads on that tab\'s flag', () => {
    const gated: Array<[string, string]> = [
      ['/members/:memberId/mandatory-products', 'products_services'],
      ['/members/:memberId/professional-services', 'professional_services'],
      ['/members/:memberId/personal-training-slots/entries', 'professional_services'],
      ['/members/:memberId/personal-training-slots', 'professional_services'],
      ['/members/:memberId/bookings', 'bookings'],
      ['/members/:memberId/training-progress', 'training_plan'],
      ['/members/:memberId/progress', 'progress'],
      ['/members/:memberId/nutrition-progress', 'nutrition'],
    ];
    for (const [path, tab] of gated) {
      const line = APP.split('\n').find((l) => l.startsWith(`app.use('${path}',`));
      expect(line, path).toContain(`requireFeatureEnabled('membership.members.${tab}')`);
    }
  });

  it('gates the Activities routes on the Calendar section tab flag', () => {
    expect(APP).toMatch(/app\.use\('\/activity-types',[^\n]*requireFeatureEnabled\('calendar\.activities'\)/);
    expect(APP).toMatch(/app\.use\('\/operating-hours',[^\n]*requireFeatureEnabled\('calendar\.operating_hours'\)/);
  });

  it('no production source reads the retired organization.activity_types key', () => {
    const dirs = [join(ROOT, 'api', 'src'), join(ROOT, 'apps', 'admin', 'src'), join(ROOT, 'apps', 'member', 'src')];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'test' || entry.name === 'migrations' || entry.name === 'node_modules') continue;
          walk(p);
        } else if (/\.(ts|tsx)$/.test(entry.name) && readFileSync(p, 'utf8').includes("'organization.activity_types'")) {
          offenders.push(p);
        }
      }
    };
    dirs.forEach(walk);
    expect(offenders).toEqual([]);
  });
});
