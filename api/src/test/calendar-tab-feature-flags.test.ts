// #3731 stage 1 — each Calendar section tab is its own child flag of
// `calendar`: turning one tab off refuses its routes and leaves the others
// alone; turning the section off refuses every tab; turning the section on
// never overrides a tab that is itself off.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const KEYS = ['calendar', 'calendar.calendar', 'calendar.activities', 'calendar.operating_hours'];
let gymId: string;

async function setFlags(values: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(values)) {
    await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  }
  invalidateFeatureFlagsCache();
}

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Calendar Tab Flags Gym');
  await createTestMembership(gymId, 'admin');
});

afterEach(async () => {
  await setFlags(Object.fromEntries(KEYS.map((k) => [k, true])));
});

afterAll(async () => {
  await setFlags(Object.fromEntries(KEYS.map((k) => [k, true])));
  await cleanupTestGyms();
  await db.end();
});

describe('#3731 Calendar section tab flags', () => {
  it('seeds the Activities tab flag under the Calendar section and retires the Organization key', async () => {
    const { rows } = await db.query<{ feature_key: string }>(
      "SELECT feature_key FROM feature_flags WHERE feature_key IN ('calendar.activities', 'organization.activity_types', 'calendar.operating_hours')",
    );
    expect(rows.map((r) => r.feature_key).sort()).toEqual(['calendar.activities', 'calendar.operating_hours']);
  });

  it('serves every tab while all flags are on', async () => {
    expect((await get('/activity-types')).status).toBe(200);
    expect((await get('/operating-hours/weekly')).status).toBe(200);
    expect((await get('/calendar-events')).status).toBe(200);
  });

  it('turning the Activities tab off refuses its routes only', async () => {
    await setFlags({ 'calendar.activities': false });
    expect((await get('/activity-types')).status).toBe(403);
    expect((await get('/operating-hours/weekly')).status).toBe(200);
    expect((await get('/calendar-events')).status).toBe(200);
  });

  it('turning the Calendar tab off leaves Activities and Operating Hours reachable', async () => {
    await setFlags({ 'calendar.calendar': false });
    expect((await get('/calendar-events')).status).toBe(403);
    expect((await get('/activity-types')).status).toBe(200);
    expect((await get('/operating-hours/weekly')).status).toBe(200);
  });

  it('turning the section off refuses every tab', async () => {
    await setFlags({ calendar: false });
    expect((await get('/activity-types')).status).toBe(403);
    expect((await get('/operating-hours/weekly')).status).toBe(403);
    expect((await get('/calendar-events')).status).toBe(403);
  });

  it('an enabled section does not override a disabled tab', async () => {
    await setFlags({ calendar: true, 'calendar.activities': false });
    expect((await get('/activity-types')).status).toBe(403);
  });
});
