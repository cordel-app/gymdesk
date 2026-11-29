// A superadmin impersonating a member must not file their own handset's push
// token under that member: the member's alerts would then ring on the
// superadmin's phone (a staff message sent to a member reached Oscar's phone).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' },
          fullName: 'Super Admin',
          firstName: 'Super',
          lastName: 'Admin',
        }),
      },
    })),
  };
});

let gymId: string;
let memberId: number;

beforeAll(async () => {
  gymId = await createTestGym('Me Devices Impersonation Gym');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Impersonated Member', ?)`,
    [gymId, `impersonated-${Date.now()}@test.com`],
  );
  memberId = insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /me/devices under impersonation', () => {
  it('registers nothing for the impersonated member', async () => {
    const res = await request
      .post('/me/devices')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-impersonate-as', `member:${memberId}`)
      .send({ platform: 'ios', token: 'tok-impersonator' });

    expect(res.status).toBe(204);
    const { rows } = await db.query(
      'SELECT id FROM member_device_tokens WHERE token = ?',
      ['tok-impersonator'],
    );
    expect(rows).toHaveLength(0);
  });
});
