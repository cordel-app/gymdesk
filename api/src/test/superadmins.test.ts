// /platform/superadmins — a read-only list. The platform role is given and removed only in the
// Clerk Dashboard, so no route here may write it or invite someone to it. Clerk is mocked.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, request } from './helpers';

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
const list = () => request.get('/platform/superadmins').set('Authorization', TEST_AUTH_HEADER);

beforeEach(() => {
  clerk.users.clear();
  clerk.createInvitation.mockReset().mockResolvedValue({ id: 'inv' });
  addUser(TEST_USER_ID, { platform_role: 'superadmin' });
  addUser(OTHER, { platform_role: 'superadmin', theme: 'dark' });
  addUser(PLAIN);
});
afterAll(async () => { await db.end(); });

describe('GET /platform/superadmins', () => {
  it('lists only the superadmins', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.map((u: any) => u.id).sort()).toEqual([OTHER, TEST_USER_ID].sort());
  });

  it('refuses a caller who is not a superadmin, or is not signed in', async () => {
    addUser(TEST_USER_ID);
    expect((await list()).status).toBe(403);
    expect((await request.get('/platform/superadmins')).status).toBe(401);
  });
});

describe('the role is not written from the app, not even by a superadmin', () => {
  it('has no route that gives it to an existing account', async () => {
    const res = await request.post('/platform/superadmins').set('Authorization', TEST_AUTH_HEADER)
      .send({ email: emailOf(PLAIN) });
    expect(res.status).toBe(404);
    expect(role(PLAIN)).toBeNull();
  });

  it('has no route that invites someone to it', async () => {
    const res = await request.post('/platform/superadmins').set('Authorization', TEST_AUTH_HEADER)
      .send({ email: emailOf(`${RUN}-new`) });
    expect(res.status).toBe(404);
    expect(clerk.createInvitation).not.toHaveBeenCalled();
  });

  it('has no route that takes it away', async () => {
    const res = await request.delete(`/platform/superadmins/${OTHER}`).set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
    expect(role(OTHER)).toBe('superadmin');
  });
});
