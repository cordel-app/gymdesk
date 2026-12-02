// #3731 stage 4 — the Members App's tab flags are declared once in the Members
// App, named by the Admin's Feature Flags page and seeded by a migration; this
// gate keeps the three in step (the two apps share no frontend module, and CI
// runs `npm test` in `api/` only), and pins the API routes only one tab reads.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MY_BOOKINGS_TAB_FLAGS, MY_TRAINING_TAB_FLAGS, TRAINING_TABS, resolveFlaggedTab, visibleFlaggedTabs,
} from '../../../apps/member/src/lib/memberWebTabs';
import { MY_PRODUCTS_TAB_FLAGS } from '../../../apps/member/src/lib/membersAppFeatures';
import { BOOKINGS_TABS, bookingsTabAfter } from '../../../apps/member/src/lib/bookingsTabs';

const ROOT = join(__dirname, '..', '..', '..');
const MIGRATIONS_DIR = join(ROOT, 'api', 'src', 'infra', 'migrations');
const MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8')).join('\n');
const LABELS_SRC = readFileSync(join(ROOT, 'apps', 'admin', 'src', 'lib', 'featureFlagLabels.ts'), 'utf8');
const adminTabKeys = [...LABELS_SRC.slice(LABELS_SRC.indexOf('MEMBER_WEB_TAB_FLAGS = ['), LABELS_SRC.indexOf('] as const;')).matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
const ME_SRC = readFileSync(join(ROOT, 'api', 'src', 'api', 'me.ts'), 'utf8');
const PROGRESS_SRC = readFileSync(join(ROOT, 'api', 'src', 'api', 'me-progress.ts'), 'utf8');

const memberTabKeys = [
  ...TRAINING_TABS.map((tab) => MY_TRAINING_TAB_FLAGS[tab]),
  ...BOOKINGS_TABS.map((tab) => MY_BOOKINGS_TAB_FLAGS[tab]),
  ...Object.values(MY_PRODUCTS_TAB_FLAGS),
];

describe('#3731 stage 4 Member Web tab flags', () => {
  it('each tab flag is a child of the section flag that gates its page', () => {
    for (const key of Object.values(MY_BOOKINGS_TAB_FLAGS)) expect(key.startsWith('member_web.my_bookings.')).toBe(true);
    for (const key of Object.values(MY_TRAINING_TAB_FLAGS)) expect(key.startsWith('member_web.my_products.')).toBe(true);
    for (const key of Object.values(MY_PRODUCTS_TAB_FLAGS)) expect(key.startsWith('member_web.my_membership.')).toBe(true);
  });

  it('the Admin names exactly the tab flags the Members App declares, in strip order', () => {
    expect(adminTabKeys).toEqual(memberTabKeys);
  });

  it('every tab flag is seeded by a migration', () => {
    expect(memberTabKeys.filter((key) => !MIGRATIONS.includes(`'${key}'`))).toEqual([]);
  });

  it('every tab flag has a label in each Admin locale', () => {
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(readFileSync(join(ROOT, 'apps', 'admin', 'locales', 'base', `${locale}.json`), 'utf8'));
      for (const key of memberTabKeys) {
        expect(messages.feature_flags[`flag_${key.replace(/\./g, '_')}`], `${locale} ${key}`).toBeTruthy();
      }
    }
  });

  it('gates the routes only one tab reads on that tab\'s flag', () => {
    expect(ME_SRC).toMatch(/meRouter\.get\('\/activity-history',[^\n]*requireFeatureEnabled\('member_web\.my_bookings\.past'\)/);
    expect(ME_SRC).toMatch(/meRouter\.get\('\/training-plans',[^\n]*requireFeatureEnabled\('member_web\.my_products\.plan'\)/);
    expect(PROGRESS_SRC).toContain("requireFeatureEnabled('member_web.my_products.progress')");
  });

  it('shows the tabs whose flag is on, in order, and falls back to the first visible one', () => {
    const on = (off: string[]) => (key: string) => !off.includes(key);
    expect(visibleFlaggedTabs(BOOKINGS_TABS, MY_BOOKINGS_TAB_FLAGS, on([]))).toEqual(['upcoming', 'past']);
    const onlyPast = visibleFlaggedTabs(BOOKINGS_TABS, MY_BOOKINGS_TAB_FLAGS, on(['member_web.my_bookings.upcoming']));
    expect(onlyPast).toEqual(['past']);
    expect(resolveFlaggedTab('upcoming', onlyPast)).toBe('past');
    expect(resolveFlaggedTab('progress', ['plan', 'progress'] as const)).toBe('progress');
    expect(resolveFlaggedTab('plan', [] as const)).toBeNull();
  });

  it('arrow keys move only between the tabs shown', () => {
    expect(bookingsTabAfter('past', 1, ['past'])).toBe('past');
    expect(bookingsTabAfter('upcoming', 1, ['upcoming', 'past'])).toBe('past');
  });
});
