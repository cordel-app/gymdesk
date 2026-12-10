// #4272 — the Add Plan card words the Membership Fee one line per member with the
// centers that member reaches: `GET /me/membership-plans` reports each family member's
// own default center beside their name, so a Default-center plan names the right one.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let userId: string;
let ownerId: number;
let childId: number;
let partnerId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function center(gym: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gym, name]);
  return insertId;
}

async function member(name: string, clerkId: string | null = null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${uniq()}@test.com`, clerkId]);
  return insertId;
}

async function defaultCenter(memberId: number, centerId: number) {
  await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default) VALUES (?, ?, ?, 1)',
    [gymId, memberId, centerId]);
}

beforeAll(async () => {
  gymId = await createTestGym();
  otherGymId = await createTestGym();
  userId = `pmc-${uniq()}`;
  const north = await center(gymId, 'North');
  const south = await center(gymId, 'South');
  // Two centers: no "sole active center" fallback applies to a member with none.
  ownerId = await member('Ana', userId);
  childId = await member('Bea');
  partnerId = await member('Carl');
  await defaultCenter(ownerId, north);
  await defaultCenter(childId, south);
  await createTestFamily(gymId, ownerId, [childId, partnerId]);
  await createTestMembership(gymId, 'member', userId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('family members carry their own default center (#4272)', () => {
  it("reports each family member's default center name, null for one with none", async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.get('/me/membership-plans').set({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
    expect(res.status).toBe(200);
    const byId = new Map<number, any>(res.body.family_members.map((m: any) => [m.member_id, m]));
    expect(res.body.family_members[0].member_id).toBe(ownerId);
    expect(byId.get(ownerId)).toMatchObject({ name: 'Ana', default_center_name: 'North' });
    expect(byId.get(childId)).toMatchObject({ name: 'Bea', default_center_name: 'South' });
    expect(byId.get(partnerId)).toMatchObject({ name: 'Carl', default_center_name: null });
  });

  it("never names another gym's center", async () => {
    const foreign = await center(otherGymId, 'Elsewhere');
    await db.query('UPDATE member_centers SET is_default = 0 WHERE gym_id = ? AND member_id = ?', [gymId, partnerId]);
    await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default) VALUES (?, ?, ?, 1)',
      [gymId, partnerId, foreign]).catch(() => undefined);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.get('/me/membership-plans').set({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
    expect(res.status).toBe(200);
    const carl = res.body.family_members.find((m: any) => m.member_id === partnerId);
    expect(carl.default_center_name).toBeNull();
  });
});
