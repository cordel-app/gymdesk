// #3731 stage 2 — each Member card tab is its own child flag of
// `membership.members`: turning one tab off refuses the routes only that tab
// reads and leaves the others alone; turning the Members item off refuses every
// tab; turning it on never overrides a tab that is itself off.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const TAB_KEYS = [
  'membership.members.profile',
  'membership.members.family',
  'membership.members.products_services',
  'membership.members.bookings',
  'membership.members.professional_services',
  'membership.members.nutrition',
  'membership.members.personal_goals',
  'membership.members.training_plan',
  'membership.members.progress',
  'membership.members.payments',
  'membership.members.purchases',
];
const KEYS = ['membership', 'membership.members', ...TAB_KEYS];
let gymId: string;
let memberId: number;

async function setFlags(values: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(values)) {
    await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  }
  invalidateFeatureFlagsCache();
}

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Member Tab Flags Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Tab Flag Member', `tab-flag-${Date.now()}@test.com`],
  );
  memberId = insertId;
});

afterEach(async () => {
  await setFlags(Object.fromEntries(KEYS.map((k) => [k, true])));
});

afterAll(async () => {
  await setFlags(Object.fromEntries(KEYS.map((k) => [k, true])));
  await cleanupTestGyms();
  await db.end();
});

describe('#3731 stage 2 Member card tab flags', () => {
  it('seeds one enabled child flag per Member card tab', async () => {
    const { rows } = await db.query<{ feature_key: string }>(
      `SELECT feature_key FROM feature_flags WHERE feature_key IN (${TAB_KEYS.map(() => '?').join(',')})`,
      TAB_KEYS,
    );
    expect(rows.map((r) => r.feature_key).sort()).toEqual([...TAB_KEYS].sort());
  });

  it('serves the tab routes while every flag is on', async () => {
    expect((await get(`/members/${memberId}/bookings`)).status).toBe(200);
    expect((await get(`/members/${memberId}/mandatory-products`)).status).toBe(200);
    expect((await get(`/members/${memberId}`)).status).toBe(200);
  });

  it('turning the Bookings tab off refuses its route only', async () => {
    await setFlags({ 'membership.members.bookings': false });
    expect((await get(`/members/${memberId}/bookings`)).status).toBe(403);
    expect((await get(`/members/${memberId}/mandatory-products`)).status).toBe(200);
    expect((await get(`/members/${memberId}`)).status).toBe(200);
  });

  it('turning the Products tab off refuses the Mandatory Products register only', async () => {
    await setFlags({ 'membership.members.products_services': false });
    expect((await get(`/members/${memberId}/mandatory-products`)).status).toBe(403);
    expect((await get(`/members/${memberId}/bookings`)).status).toBe(200);
  });

  it('turning the Members item off refuses every tab', async () => {
    await setFlags({ 'membership.members': false });
    expect((await get(`/members/${memberId}/bookings`)).status).toBe(403);
    expect((await get(`/members/${memberId}/mandatory-products`)).status).toBe(403);
  });

  it('an enabled Members item does not override a disabled tab', async () => {
    await setFlags({ 'membership.members': true, 'membership.members.bookings': false });
    expect((await get(`/members/${memberId}/bookings`)).status).toBe(403);
  });
});
