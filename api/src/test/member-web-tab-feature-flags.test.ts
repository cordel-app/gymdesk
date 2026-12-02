// #3731 stage 4 — the Members App's in-page tabs are child flags of the Member
// Web section that gates their page: turning one tab off refuses the route only
// that tab reads and leaves its sibling alone; turning the section off refuses
// every tab; turning it on never overrides a tab that is itself off.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const TAB_KEYS = [
  'member_web.my_bookings.upcoming',
  'member_web.my_bookings.past',
  'member_web.my_products.plan',
  'member_web.my_products.progress',
];
const RESET = ['member_web', 'member_web.my_bookings', 'member_web.my_products', ...TAB_KEYS];
let gymId: string;

async function setFlags(values: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(values)) {
    await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  }
  invalidateFeatureFlagsCache();
}

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Member Web Tab Flags Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Tab Flags Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email)`,
    [gymId, `member-web-tab-flags-${Date.now()}@test.com`, TEST_USER_ID],
  );
});

afterEach(async () => {
  await setFlags(Object.fromEntries(RESET.map((k) => [k, true])));
});

afterAll(async () => {
  await setFlags(Object.fromEntries(RESET.map((k) => [k, true])));
  await cleanupTestGyms();
  await db.end();
});

describe('#3731 stage 4 Members App tab flags', () => {
  it('seeds every tab flag enabled', async () => {
    const { rows } = await db.query<{ feature_key: string; enabled: number }>(
      `SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (${TAB_KEYS.map(() => '?').join(',')})`,
      TAB_KEYS,
    );
    expect(rows.map((r) => r.feature_key).sort()).toEqual([...TAB_KEYS].sort());
    expect(rows.every((r) => Number(r.enabled) === 1)).toBe(true);
  });

  it('serves every tab route while the flags are on', async () => {
    expect((await get('/me/activity-history')).status).toBe(200);
    expect((await get('/me/training-plans')).status).toBe(200);
    expect((await get('/me/progress/exercises')).status).toBe(200);
  });

  it('turning Past off refuses the history only, never the shared schedule', async () => {
    await setFlags({ 'member_web.my_bookings.past': false });
    expect((await get('/me/activity-history')).status).toBe(403);
    expect((await get('/me/schedule')).status).toBe(200);
  });

  it('turning Upcoming off leaves the history and the schedule the Calendar also reads', async () => {
    await setFlags({ 'member_web.my_bookings.upcoming': false });
    expect((await get('/me/activity-history')).status).toBe(200);
    expect((await get('/me/schedule')).status).toBe(200);
  });

  it('turning My Training Plan off refuses the plans only', async () => {
    await setFlags({ 'member_web.my_products.plan': false });
    expect((await get('/me/training-plans')).status).toBe(403);
    expect((await get('/me/progress/exercises')).status).toBe(200);
  });

  it('turning Progress off refuses the progress only', async () => {
    await setFlags({ 'member_web.my_products.progress': false });
    expect((await get('/me/progress/exercises')).status).toBe(403);
    expect((await get('/me/training-plans')).status).toBe(200);
  });

  it('turning the section off refuses every tab', async () => {
    await setFlags({ 'member_web.my_bookings': false, 'member_web.my_products': false });
    expect((await get('/me/activity-history')).status).toBe(403);
    expect((await get('/me/training-plans')).status).toBe(403);
    expect((await get('/me/progress/exercises')).status).toBe(403);
  });

  it('an enabled section does not override a disabled tab', async () => {
    await setFlags({ 'member_web.my_bookings': true, 'member_web.my_bookings.past': false });
    expect((await get('/me/activity-history')).status).toBe(403);
    await setFlags({ 'member_web.my_products': true, 'member_web.my_products.progress': false });
    expect((await get('/me/progress/exercises')).status).toBe(403);
  });
});
