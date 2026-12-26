// #4451 stage 3: a linked Member's First Name / Last Name reach their Clerk user as
// Clerk's own `firstName` / `lastName`; an unlinked Member is never sent to Clerk; a
// Clerk failure never loses the saved profile and is reconciled later.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

const clerk = vi.hoisted(() => ({
  getUser: vi.fn(),
  updateUser: vi.fn(),
  updateUserMetadata: vi.fn(),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: clerk.getUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
        updateUser: clerk.updateUser,
        updateUserMetadata: clerk.updateUserMetadata,
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
        getInvitationList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const staffUser = { id: TEST_USER_ID, publicMetadata: {}, firstName: 'Test', lastName: 'User', fullName: 'Test User', emailAddresses: [] };

const api = (gymId: string, method: 'get' | 'post' | 'put', path: string) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

let seq = 0;
const unique = (tag: string) => `${tag}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

async function insertMember(gymId: string, opts: { first: string; last: string | null; clerkUserId?: string | null }) {
  const name = [opts.first, opts.last].filter(Boolean).join(' ');
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, first_name, last_name, email, clerk_user_id) VALUES (?, ?, ?, ?, ?, ?)',
    [gymId, name, opts.first, opts.last, `${unique('m')}@clerk-name-sync.test`, opts.clerkUserId ?? null],
  );
  return insertId as number;
}

async function rowOf(id: number) {
  const { rows } = await db.query<any>('SELECT name, first_name, last_name, clerk_name_sync_pending FROM members WHERE id = ?', [id]);
  return rows[0];
}

let gymId: string;
let otherGymId: string;

beforeAll(async () => {
  gymId = await createTestGym('Clerk Name Sync Gym');
  otherGymId = await createTestGym('Clerk Name Sync Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

beforeEach(() => {
  clerk.getUser.mockReset().mockResolvedValue(staffUser);
  clerk.updateUser.mockReset().mockResolvedValue({});
  clerk.updateUserMetadata.mockReset().mockResolvedValue({});
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('staff saves a linked Member', () => {
  it("sends First Name and Last Name to the Member's Clerk user", async () => {
    const clerkUserId = unique('user');
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId });

    const res = await api(gymId, 'put', `/members/${id}`).send({ first_name: 'Anna', last_name: 'García López' });

    expect(res.status).toBe(200);
    expect(clerk.updateUser).toHaveBeenCalledTimes(1);
    expect(clerk.updateUser).toHaveBeenCalledWith(clerkUserId, { firstName: 'Anna', lastName: 'García López' });
    expect(await rowOf(id)).toMatchObject({ name: 'Anna García López', clerk_name_sync_pending: 0 });
  });

  it('sends an empty Last Name as empty, never a concatenated name', async () => {
    const clerkUserId = unique('user');
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId });

    await api(gymId, 'put', `/members/${id}`).send({ last_name: '' });

    expect(clerk.updateUser).toHaveBeenCalledWith(clerkUserId, { firstName: 'Ana', lastName: '' });
  });

  it('does not call Clerk when the save does not touch the name', async () => {
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId: unique('user') });

    const res = await api(gymId, 'put', `/members/${id}`).send({ phone: '600111222' });

    expect(res.status).toBe(200);
    expect(clerk.updateUser).not.toHaveBeenCalled();
  });

  it('keeps the saved profile when Clerk fails, and reconciles it later', async () => {
    const clerkUserId = unique('user');
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId });
    clerk.updateUser.mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { status: 503 }));

    const res = await api(gymId, 'put', `/members/${id}`).send({ first_name: 'Marta', last_name: 'Puig' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ first_name: 'Marta', last_name: 'Puig', name: 'Marta Puig', clerk_name_sync_pending: 1 });
    expect(await rowOf(id)).toMatchObject({ name: 'Marta Puig', clerk_name_sync_pending: 1 });

    // Staff opening the Member retries it; Clerk is back.
    clerk.getUser.mockResolvedValue({ ...staffUser, id: clerkUserId });
    const status = await api(gymId, 'get', `/members/${id}/clerk-status`);

    expect(status.status).toBe(200);
    expect(status.body.clerk_name_sync_pending).toBe(false);
    expect(clerk.updateUser).toHaveBeenLastCalledWith(clerkUserId, { firstName: 'Marta', lastName: 'Puig' });
    expect((await rowOf(id)).clerk_name_sync_pending).toBe(0);
  });

  it('retries a pending sync on the next save even when the name is not in it', async () => {
    const clerkUserId = unique('user');
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId });
    await db.query('UPDATE members SET clerk_name_sync_pending = 1 WHERE id = ?', [id]);

    await api(gymId, 'put', `/members/${id}`).send({ phone: '600333444' });

    expect(clerk.updateUser).toHaveBeenCalledWith(clerkUserId, { firstName: 'Ana', lastName: 'García' });
    expect((await rowOf(id)).clerk_name_sync_pending).toBe(0);
  });

  it("does not sync or touch another gym's Member", async () => {
    const id = await insertMember(gymId, { first: 'Ana', last: 'García', clerkUserId: unique('user') });

    const res = await api(otherGymId, 'put', `/members/${id}`).send({ first_name: 'Intrusa' });

    expect(res.status).toBe(404);
    expect(clerk.updateUser).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({ first_name: 'Ana', clerk_name_sync_pending: 0 });
  });
});

describe('a Member with no linked Clerk user', () => {
  it('is created and updated without any Clerk call', async () => {
    const created = await api(gymId, 'post', '/members')
      .send({ first_name: 'Pau', last_name: 'Serra', email: `${unique('new')}@clerk-name-sync.test` });
    expect(created.status).toBe(201);

    const updated = await api(gymId, 'put', `/members/${created.body.id}`).send({ first_name: 'Pol' });

    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ first_name: 'Pol', last_name: 'Serra', clerk_name_sync_pending: 0 });
    expect(clerk.updateUser).not.toHaveBeenCalled();
  });
});

describe('linking a Member to a Clerk account', () => {
  // members.clerk_user_id is unique platform-wide and the linking user is TEST_USER_ID.
  afterEach(async () => {
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ? AND gym_id IN (?, ?)', [TEST_USER_ID, gymId, otherGymId]);
  });

  it("gives the Clerk user the Member's First / Last Name, not Clerk's own", async () => {
    const email = `${unique('invited')}@clerk-name-sync.test`;
    const { insertId: id } = await db.query(
      'INSERT INTO members (gym_id, name, first_name, last_name, email) VALUES (?, ?, ?, ?, ?)',
      [gymId, 'Núria Vidal Roca', 'Núria', 'Vidal Roca', email],
    );
    clerk.getUser.mockResolvedValue({
      ...staffUser, emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: 'verified' } }], firstName: 'nuria', lastName: null, fullName: 'nuria',
    });

    const res = await request.post('/me/link').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

    expect(res.status).toBe(200);
    expect(clerk.updateUser).toHaveBeenCalledWith(TEST_USER_ID, { firstName: 'Núria', lastName: 'Vidal Roca' });
    expect(await rowOf(id)).toMatchObject({ name: 'Núria Vidal Roca', first_name: 'Núria', last_name: 'Vidal Roca', clerk_name_sync_pending: 0 });
  });

  it('still links when Clerk cannot take the name, leaving it pending', async () => {
    const email = `${unique('invited')}@clerk-name-sync.test`;
    const { insertId: id } = await db.query(
      'INSERT INTO members (gym_id, name, first_name, last_name, email) VALUES (?, ?, ?, ?, ?)',
      [gymId, 'Joan Soler', 'Joan', 'Soler', email],
    );
    clerk.getUser.mockResolvedValue({ ...staffUser, emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: 'verified' } }] });
    clerk.updateUser.mockRejectedValue(new Error('Clerk down'));

    const res = await request.post('/me/link').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

    expect(res.status).toBe(200);
    const { rows } = await db.query<any>('SELECT clerk_user_id, clerk_name_sync_pending FROM members WHERE id = ?', [id]);
    expect(rows[0]).toMatchObject({ clerk_user_id: TEST_USER_ID, clerk_name_sync_pending: 1 });
  });
});
