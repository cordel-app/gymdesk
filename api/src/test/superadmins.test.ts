// /platform/superadmins — granting the platform role, or inviting someone to it, is
// recorded in the Audit Log; the app never takes it away. Clerk is mocked; the audit rows are real.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, eventually, request } from './helpers';

const clerk = vi.hoisted(() => ({
  users: new Map<string, any>(),
  createInvitation: vi.fn(),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: async (id: string) => {
          const user = clerk.users.get(id);
          if (!user) throw Object.assign(new Error('not found'), { status: 404 });
          return user;
        },
        getUserList: async ({ emailAddress }: { emailAddress?: string[] }) => {
          const data = [...clerk.users.values()]
            .filter((u) => !emailAddress || emailAddress.includes(u.emailAddresses[0].emailAddress));
          return { data, totalCount: data.length };
        },
        updateUserMetadata: async (id: string, { publicMetadata }: any) => {
          const user = clerk.users.get(id);
          user.publicMetadata = { ...user.publicMetadata, ...publicMetadata };
          return user;
        },
      },
      invitations: { createInvitation: clerk.createInvitation, revokeInvitation: vi.fn() },
    })),
  };
});

const RUN = `sup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const OTHER = `${RUN}-other`;
const PLAIN = `${RUN}-plain`;
const emailOf = (id: string) => `${id}@superadmins.test`;

function addUser(id: string, publicMetadata: Record<string, unknown> = {}) {
  clerk.users.set(id, {
    id, firstName: 'Root', lastName: 'User', fullName: 'Root User', createdAt: Date.now(),
    emailAddresses: [{ id: 'e1', emailAddress: emailOf(id) }], primaryEmailAddressId: 'e1', publicMetadata,
  });
}
const role = (id: string) => clerk.users.get(id).publicMetadata.platform_role ?? null;
const grant = (email: string) => request.post('/platform/superadmins').set('Authorization', TEST_AUTH_HEADER).send({ email });
const revoke = (id: string) => request.delete(`/platform/superadmins/${id}`).set('Authorization', TEST_AUTH_HEADER);
const auditRow = async (action: string, entityId: string) => {
  const rows = await eventually(async () => (await db.query<any>(
    "SELECT * FROM audit_logs WHERE entity_type = 'superadmin' AND action = ? AND entity_id = ?", [action, entityId],
  )).rows, (r) => r.length > 0);
  expect(rows).toHaveLength(1);
  return rows[0];
};

beforeEach(async () => {
  await db.query("DELETE FROM audit_logs WHERE entity_type = 'superadmin' AND entity_id LIKE ?", [`${RUN}%`]);
  clerk.users.clear();
  clerk.createInvitation.mockReset().mockResolvedValue({ id: 'inv' });
  addUser(TEST_USER_ID, { platform_role: 'superadmin' });
  addUser(OTHER, { platform_role: 'superadmin', theme: 'dark' });
  addUser(PLAIN);
});
afterAll(async () => {
  await db.query("DELETE FROM audit_logs WHERE entity_type = 'superadmin' AND entity_id LIKE ?", [`${RUN}%`]);
  await db.end();
});

describe('the role is not taken away from the app', () => {
  it('has no route that revokes a superadmin', async () => {
    expect((await revoke(OTHER)).status).toBe(404);
    expect(role(OTHER)).toBe('superadmin');
  });
});

describe('POST /platform/superadmins', () => {
  it('refuses a caller who is not a superadmin, or is not signed in', async () => {
    addUser(TEST_USER_ID);
    expect((await grant(emailOf(PLAIN))).status).toBe(403);
    expect((await request.post('/platform/superadmins').send({ email: emailOf(PLAIN) })).status).toBe(401);
    expect(role(PLAIN)).toBeNull();
  });

  it('gives the role to an existing account and records it', async () => {
    expect((await grant(emailOf(PLAIN))).status).toBe(201);
    expect(role(PLAIN)).toBe('superadmin');
    expect(await auditRow('grant', PLAIN)).toMatchObject({
      gym_id: null, actor_user_id: TEST_USER_ID, actor_name: 'Root User', entity_name: emailOf(PLAIN),
    });
  });

  it('records the invitation of someone with no account yet', async () => {
    const email = emailOf(`${RUN}-new`);
    expect((await grant(email)).body).toEqual({ status: 'invited', email });
    expect(await auditRow('invite', email)).toMatchObject({ actor_user_id: TEST_USER_ID });
  });
});
