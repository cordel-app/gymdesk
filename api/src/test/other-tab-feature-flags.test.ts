// #3731 stage 3 — the Nutrition Library's tabs (Foods, Nutrition Goals) and
// Settings → Tax & Compliance's tabs are child flags: turning one tab off
// refuses the routes only that tab reads and leaves the rest alone; turning the
// parent off refuses every tab; turning it on never overrides a tab that is
// itself off.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const LIBRARY_TAB_KEYS = ['nutrition.nutrition_library.foods', 'nutrition.nutrition_library.nutrition_goals'];
const TAX_TAB_KEYS = [
  'system.tax_compliance.profile',
  'system.tax_compliance.configuration',
  'system.tax_compliance.e_invoicing',
  'system.tax_compliance.credentials',
  'system.tax_compliance.history',
];
const SEEDED = [...LIBRARY_TAB_KEYS, 'system.tax_compliance', ...TAX_TAB_KEYS];
const RESET = ['nutrition', 'nutrition.nutrition_library', 'system', ...SEEDED];
let gymId: string;

async function setFlags(values: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(values)) {
    await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  }
  invalidateFeatureFlagsCache();
}

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Other Tab Flags Gym');
  await createTestMembership(gymId, 'admin');
});

afterEach(async () => {
  await setFlags(Object.fromEntries(RESET.map((k) => [k, true])));
});

afterAll(async () => {
  await setFlags(Object.fromEntries(RESET.map((k) => [k, true])));
  await cleanupTestGyms();
  await db.end();
});

describe('#3731 stage 3 tab flags', () => {
  it('seeds every new flag enabled', async () => {
    const { rows } = await db.query<{ feature_key: string; enabled: number }>(
      `SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (${SEEDED.map(() => '?').join(',')})`,
      SEEDED,
    );
    expect(rows.map((r) => r.feature_key).sort()).toEqual([...SEEDED].sort());
    expect(rows.every((r) => Number(r.enabled) === 1)).toBe(true);
  });

  it('serves the tab routes while every flag is on', async () => {
    expect((await get('/nutrition-goals')).status).toBe(200);
    expect((await get('/nutrition-library/categories')).status).toBe(200);
    expect((await get('/system/tax-compliance/profile')).status).toBe(200);
    expect((await get('/system/tax-compliance/configuration')).status).toBe(200);
    expect((await get('/system/tax-compliance/history')).status).toBe(200);
    expect((await get('/system/tax-compliance/credentials')).status).toBe(200);
  });

  it('turning Nutrition Goals off refuses its catalogue only, never the shared food library', async () => {
    await setFlags({ 'nutrition.nutrition_library.nutrition_goals': false });
    expect((await get('/nutrition-goals')).status).toBe(403);
    expect((await get('/nutrition-library/categories')).status).toBe(200);
  });

  it('turning the Foods tab off leaves the food library the nutrition plans also read', async () => {
    await setFlags({ 'nutrition.nutrition_library.foods': false });
    expect((await get('/nutrition-library/categories')).status).toBe(200);
    expect((await get('/nutrition-goals')).status).toBe(200);
  });

  it('turning the History tab off refuses the history only', async () => {
    await setFlags({ 'system.tax_compliance.history': false });
    expect((await get('/system/tax-compliance/history')).status).toBe(403);
    expect((await get('/system/tax-compliance/profile')).status).toBe(200);
    expect((await get('/system/tax-compliance/configuration')).status).toBe(200);
  });

  it('turning the Configuration tab off refuses the configuration, not its options', async () => {
    await setFlags({ 'system.tax_compliance.configuration': false });
    expect((await get('/system/tax-compliance/configuration')).status).toBe(403);
    expect((await get('/system/tax-compliance/configuration/options')).status).toBe(200);
    expect((await get('/system/tax-compliance/history')).status).toBe(200);
  });

  it('turning the Credentials tab off refuses the credentials only', async () => {
    await setFlags({ 'system.tax_compliance.credentials': false });
    expect((await get('/system/tax-compliance/credentials')).status).toBe(403);
    expect((await get('/system/tax-compliance/integrations')).status).toBe(200);
  });

  it('turning Tax & Compliance off refuses every tab', async () => {
    await setFlags({ 'system.tax_compliance': false });
    for (const path of ['profile', 'configuration', 'integrations', 'credentials', 'history']) {
      expect((await get(`/system/tax-compliance/${path}`)).status, path).toBe(403);
    }
  });

  it('an enabled parent does not override a disabled tab', async () => {
    await setFlags({ 'system.tax_compliance': true, 'system.tax_compliance.history': false });
    expect((await get('/system/tax-compliance/history')).status).toBe(403);
    await setFlags({ 'nutrition.nutrition_library': true, 'nutrition.nutrition_library.nutrition_goals': false });
    expect((await get('/nutrition-goals')).status).toBe(403);
  });
});
