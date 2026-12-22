// #4451 stage 4: the Members App's required profile fields — Email, Phone,
// NIF/NIE/Passport and Gender (Emergency contact is optional since #4710). `GET /me/profile` names what is
// missing, `PUT /me/profile/completion` refuses an incomplete or invalid profile,
// and the API (not the form) is what makes the rule impossible to bypass.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

const clerk = vi.hoisted(() => ({ updateUser: vi.fn() }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({ id: 'test-user-id', publicMetadata: {}, emailAddresses: [] }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
        updateUser: clerk.updateUser,
        updateUserMetadata: vi.fn().mockResolvedValue({}),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
        getInvitationList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const COMPLETE = {
  first_name: 'Laia',
  last_name: 'Ferrer Mas',
  phone: '600 111 222',
  nif_nie_passport: '12345678Z',
  gender: 'Woman',
  emergency_contact: 'Jordi Ferrer 600 333 444',
};

const asMember = (method: 'get' | 'put' | 'patch', path: string, gid = gymId) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);

let gymId: string;
let otherGymId: string;
let memberId: number;

async function rowOf(id: number) {
  const { rows } = await db.query<any>(
    `SELECT name, first_name, last_name, phone, nif_nie_passport, gender, emergency_contact, clerk_name_sync_pending
       FROM members WHERE id = ?`,
    [id],
  );
  return rows[0];
}

beforeAll(async () => {
  gymId = await createTestGym('Profile Completion Gym');
  otherGymId = await createTestGym('Profile Completion Other Gym');
  await createTestMembership(gymId, 'member');
  await createTestMembership(otherGymId, 'member');
  // `clerk_user_id` is unique across the table: the test user's one row is re-pointed here.
  await db.query(
    `INSERT INTO members (gym_id, name, first_name, last_name, email, clerk_user_id) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), first_name = VALUES(first_name),
       last_name = VALUES(last_name), email = VALUES(email), deleted_at = NULL`,
    [gymId, 'Laia', 'Laia', null, `profile-completion-${Date.now()}@test.local`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
  memberId = rows[0].id;
});

beforeEach(async () => {
  clerk.updateUser.mockReset().mockResolvedValue({});
  await db.query(
    `UPDATE members SET name = 'Laia', first_name = 'Laia', last_name = NULL, phone = NULL, nif_nie_passport = NULL,
       gender = NULL, emergency_contact = NULL, clerk_name_sync_pending = 0 WHERE id = ?`,
    [memberId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /me/profile', () => {
  it('names every required field the Member has not filled in', async () => {
    const res = await asMember('get', '/me/profile');

    expect(res.status).toBe(200);
    expect(res.body.profile_missing_fields).toEqual(['phone', 'nif_nie_passport', 'gender']);
  });

  it('reports nothing missing once every required field is held, with no Emergency contact (#4710)', async () => {
    await db.query(
      `UPDATE members SET phone = '600', nif_nie_passport = '12345678Z', gender = 'Man' WHERE id = ?`,
      [memberId],
    );

    const res = await asMember('get', '/me/profile');

    expect(res.body.profile_missing_fields).toEqual([]);
  });
});

describe('PUT /me/profile/completion', () => {
  it('returns 401 without auth', async () => {
    const res = await request.put('/me/profile/completion').set('x-gym-id', gymId).send(COMPLETE);
    expect(res.status).toBe(401);
  });

  it('saves the profile, after which nothing is missing', async () => {
    const res = await asMember('put', '/me/profile/completion').send(COMPLETE);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Laia Ferrer Mas', profile_missing_fields: [] });
    expect(await rowOf(memberId)).toMatchObject({
      name: 'Laia Ferrer Mas', first_name: 'Laia', last_name: 'Ferrer Mas', phone: '600 111 222',
      nif_nie_passport: '12345678Z', gender: 'Woman', emergency_contact: 'Jordi Ferrer 600 333 444',
    });
  });

  it("sends a changed name to the Member's Clerk user as First / Last Name", async () => {
    await asMember('put', '/me/profile/completion').send(COMPLETE);

    expect(clerk.updateUser).toHaveBeenCalledWith(TEST_USER_ID, { firstName: 'Laia', lastName: 'Ferrer Mas' });
    expect((await rowOf(memberId)).clerk_name_sync_pending).toBe(0);
  });

  it('keeps the saved profile when Clerk fails, leaving the name sync pending', async () => {
    clerk.updateUser.mockRejectedValueOnce(new Error('Clerk down'));

    const res = await asMember('put', '/me/profile/completion').send(COMPLETE);

    expect(res.status).toBe(200);
    expect(await rowOf(memberId)).toMatchObject({ name: 'Laia Ferrer Mas', clerk_name_sync_pending: 1 });
  });

  it.each([
    ['phone'], ['nif_nie_passport'], ['gender'], ['first_name'],
  ])('refuses a profile without %s and writes nothing', async (field) => {
    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, [field]: '   ' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'missing', fields: [field] });
    expect(await rowOf(memberId)).toMatchObject({ phone: null, nif_nie_passport: null, gender: null, emergency_contact: null });
  });

  it('reports every missing field at once', async () => {
    const res = await asMember('put', '/me/profile/completion').send({ first_name: 'Laia' });

    expect(res.status).toBe(400);
    expect(res.body.fields).toEqual(['phone', 'nif_nie_passport', 'gender']);
  });

  // #4710: Emergency contact is optional.
  it.each([['empty', '  '], ['null', null]])('saves with an %s Emergency contact, storing none', async (_label, value) => {
    await db.query(`UPDATE members SET emergency_contact = 'Mum 600' WHERE id = ?`, [memberId]);

    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, emergency_contact: value });

    expect(res.status).toBe(200);
    expect(res.body.profile_missing_fields).toEqual([]);
    expect(await rowOf(memberId)).toMatchObject({ phone: '600 111 222', emergency_contact: null });
  });

  it('keeps the stored Emergency contact when the body does not mention it', async () => {
    await db.query(`UPDATE members SET emergency_contact = 'Mum 600' WHERE id = ?`, [memberId]);
    const { emergency_contact: _omitted, ...body } = COMPLETE;

    const res = await asMember('put', '/me/profile/completion').send(body);

    expect(res.status).toBe(200);
    expect(await rowOf(memberId)).toMatchObject({ phone: '600 111 222', emergency_contact: 'Mum 600' });
  });

  it.each([['too long', 'x'.repeat(256)], ['not text', 600]])('refuses an Emergency contact that is %s', async (_label, value) => {
    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, emergency_contact: value });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid', fields: ['emergency_contact'] });
  });

  it('refuses a NIF with the wrong control letter', async () => {
    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, nif_nie_passport: '12345678A' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid', fields: ['nif_nie_passport'] });
  });

  it('refuses a gender outside the offered values', async () => {
    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, gender: 'Robot' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid', fields: ['gender'] });
  });

  it('accepts an empty Last Name', async () => {
    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, last_name: '' });

    expect(res.status).toBe(200);
    expect(await rowOf(memberId)).toMatchObject({ name: 'Laia', last_name: null });
  });

  it('never writes the email, even when the body names one', async () => {
    const { email } = (await asMember('get', '/me/profile')).body;

    const res = await asMember('put', '/me/profile/completion').send({ ...COMPLETE, email: 'other@test.local' });

    expect(res.status).toBe(200);
    expect(res.body.email).toBe(email);
  });

  it("does not reach a Member of another gym (the caller has no Member there)", async () => {
    const res = await asMember('put', '/me/profile/completion', otherGymId).send(COMPLETE);

    expect(res.status).toBe(404);
    expect(await rowOf(memberId)).toMatchObject({ phone: null });
  });
});

describe('PATCH /me/profile', () => {
  it('refuses to clear the Phone', async () => {
    await db.query(`UPDATE members SET phone = '600' WHERE id = ?`, [memberId]);

    const res = await asMember('patch', '/me/profile').send({ phone: '' });

    expect(res.status).toBe(400);
    expect((await rowOf(memberId)).phone).toBe('600');
  });

  it('still changes the Phone to a new value', async () => {
    const res = await asMember('patch', '/me/profile').send({ phone: ' 699 000 111 ' });

    expect(res.status).toBe(200);
    expect((await rowOf(memberId)).phone).toBe('699 000 111');
  });
});
