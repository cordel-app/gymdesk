// #4781: which personal fields of a Staff or Member record each role receives.
// The rule is the API's: a field a role does not receive is absent from the answer.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMBER_UNANSWERED_COLUMNS } from '../domain/personalDataFields';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership,
  eventually, request,
} from './helpers';

const clerk = vi.hoisted(() => ({ getUser: vi.fn() }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: clerk.getUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
        updateUser: vi.fn().mockResolvedValue({}),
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

const EMAIL = `personal-data-${Date.now()}@test.local`;
const clerkUser = (publicMetadata: Record<string, unknown> = {}) => ({
  id: TEST_USER_ID, publicMetadata, emailAddresses: [{ id: 'e1', emailAddress: EMAIL, verification: { status: 'verified' } }],
});
beforeEach(() => { clerk.getUser.mockReset(); clerk.getUser.mockResolvedValue(clerkUser()); });

const STAFF_PRIVATE = {
  national_id: 'NATIONAL-1', date_of_birth: '1990-05-04', personal_phone: '600000001',
  emergency_contact: 'Staff Emergency', emergency_phone: '600000002', notes: 'Staff private notes',
  employment_status: 'active', employee_number: 'EMP-77', hire_date: '2025-01-15',
  contract_end_date: '2030-01-01', termination_date: '2030-02-01', created_by: 'Somebody', modified_by: 'Somebody',
};
const STAFF_PRIVATE_KEYS = [...Object.keys(STAFF_PRIVATE), 'contract_days_remaining'];
const STAFF_SHARED = {
  first_name: 'Colleague', last_name: 'Zed', email: 'colleague@test.local', mobile_phone: '600000003',
  company_email: 'zed@gym.test', company_phone: '930000000', profile: 'Front Desk', current_status: 'available',
  working_days: 'Mon,Tue', work_start_time: '09:00:00',
};
const MEMBER_ID_FIELDS = { nif_nie_passport: '12345678Z', address: 'Carrer Major 1' };
const MEMBER_SHARED = {
  name: 'Member One', first_name: 'Member', last_name: 'One', phone: '611111111', gender: 'Woman', emergency_contact: 'Member Emergency', notes: 'Internal note',
};

let gymId: string;
let staffId: number;
let memberId: number;

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** The signed-in user's profiles in the gym: the first is the login's own role. */
async function actAs(role: string, profiles: string[] = []) {
  await db.query('DELETE FROM staff_profiles WHERE gym_id = ? AND staff_id <> ?', [gymId, staffId]);
  await db.query('DELETE FROM staff WHERE gym_id = ? AND id <> ?', [gymId, staffId]);
  await db.query('DELETE FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
  await createTestMembership(gymId, role as any);
  if (profiles.length === 0) return;
  const { rows: [{ id: membershipId }] } = await db.query<any>(
    'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, gym_membership_id, first_name, last_name, email, profile, hire_date)
     VALUES (?, ?, 'Me', 'Myself', ?, ?, '2025-01-01')`,
    [gymId, membershipId, `me-${EMAIL}`, profiles[0]],
  );
  for (const p of profiles) {
    await db.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, insertId, p]);
  }
}

const row = (res: any, id: number) => res.body.find((r: any) => r.id === id);

beforeAll(async () => {
  gymId = await createTestGym('Personal Data Gym');
  const staff = { ...STAFF_SHARED, ...STAFF_PRIVATE };
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, ${Object.keys(staff).join(', ')}) VALUES (?, ${Object.keys(staff).map(() => '?').join(', ')})`,
    [gymId, ...Object.values(staff)],
  );
  staffId = insertId as number;
  await db.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, staffId, 'Front Desk']);
  const member = { ...MEMBER_SHARED, ...MEMBER_ID_FIELDS, email: EMAIL };
  const { insertId: mid } = await db.query(
    `INSERT INTO members (gym_id, ${Object.keys(member).join(', ')}) VALUES (?, ${Object.keys(member).map(() => '?').join(', ')})`,
    [gymId, ...Object.values(member)],
  );
  memberId = mid as number;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Staff records', () => {
  it.each(['trainer_performance', 'nutritionist', 'front_desk'])('%s receives the work fields and none of the personal ones', async (role) => {
    await actAs(role);
    const list = await get('/staff');
    const detail = await get(`/staff/${staffId}`);
    expect([list.status, detail.status]).toEqual([200, 200]);
    for (const answer of [row(list, staffId), detail.body]) {
      expect(answer).toMatchObject({ ...STAFF_SHARED, profiles: ['Front Desk'] });
      expect(STAFF_PRIVATE_KEYS.filter((k) => k in answer)).toEqual([]);
    }
  });

  it('a Gym Manager receives everything', async () => {
    await actAs('admin');
    for (const answer of [row(await get('/staff'), staffId), (await get(`/staff/${staffId}`)).body]) {
      expect(STAFF_PRIVATE_KEYS.filter((k) => !(k in answer))).toEqual([]);
      expect(answer.national_id).toBe('NATIONAL-1');
    }
  });

  it('two profiles receive the union of both', async () => {
    await actAs('trainer_performance', ['Personal Trainer', 'Nutritionist']);
    expect((await get(`/staff/${staffId}`)).body).not.toHaveProperty('national_id');
    await actAs('trainer_performance', ['Personal Trainer', 'Gym Manager']);
    expect((await get(`/staff/${staffId}`)).body.national_id).toBe('NATIONAL-1');
  });

  it('a hidden field cannot be found by filtering, searching or sorting', async () => {
    await actAs('front_desk');
    expect((await get('/staff?employment_status=active')).status).toBe(403);
    expect((await get('/staff?q=EMP-77')).body).toEqual([]);
    expect((await get('/staff?q=Colleague')).body).toHaveLength(1);

    const { insertId } = await db.query(
      `INSERT INTO staff (gym_id, first_name, last_name, email, profile, hire_date) VALUES (?, 'Early', 'Aaa', ?, 'Front Desk', '2030-01-01')`,
      [gymId, `early-${EMAIL}`],
    );
    const ids = async () => (await get('/staff?sort=hire_date&dir=asc')).body.map((r: any) => r.id);
    expect(await ids()).toEqual([insertId, staffId]); // by name, not by hire date
    await actAs('admin'); // removes the second record
    expect((await get('/staff?employment_status=active')).body).toHaveLength(1);
    expect((await get('/staff?q=EMP-77')).body).toHaveLength(1);
  });

  it('the audit log never holds the whole national id', async () => {
    await actAs('admin');
    const res = await request.put(`/staff/${staffId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ ...STAFF_SHARED, ...STAFF_PRIVATE, national_id: 'NATIONAL-2' });
    expect(res.status).toBe(200);
    expect(res.body.national_id).toBe('NATIONAL-2');
    const logs = await eventually(
      async () => (await db.query<any>("SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = 'staff' AND action = 'update'", [gymId])).rows,
      (rows) => rows.length > 0,
    );
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toMatch(/NATIONAL-[12]/);
    await db.query('UPDATE staff SET national_id = ? WHERE id = ?', ['NATIONAL-1', staffId]);
  });
});

describe('Member records, for staff', () => {
  it.each(['trainer_performance', 'nutritionist'])('%s receives neither the document nor the address', async (role) => {
    await actAs(role);
    const list = await get('/members');
    const detail = await get(`/members/${memberId}`);
    expect([list.status, detail.status]).toEqual([200, 200]);
    for (const answer of [row(list, memberId), detail.body]) {
      expect(answer).toMatchObject(MEMBER_SHARED);
      expect(answer).not.toHaveProperty('nif_nie_passport');
      expect(answer).not.toHaveProperty('address');
    }
    expect((await get('/members?nif_nie_passport=1234')).status).toBe(403);
  });

  it.each(['admin', 'front_desk'])('%s receives and can search both', async (role) => {
    await actAs(role);
    for (const answer of [row(await get('/members?nif_nie_passport=12345678Z'), memberId), (await get(`/members/${memberId}`)).body]) {
      expect(answer).toMatchObject({ ...MEMBER_SHARED, ...MEMBER_ID_FIELDS });
    }
  });

  it('a trainer who is also Front Desk receives them', async () => {
    await actAs('trainer_performance', ['Personal Trainer', 'Front Desk']);
    expect((await get(`/members/${memberId}`)).body).toMatchObject(MEMBER_ID_FIELDS);
  });

  it('a superadmin receives everything, and only the impersonated role\'s fields while impersonating', async () => {
    await actAs('trainer_performance');
    clerk.getUser.mockImplementation(async (id: string) => ({ ...clerkUser(id === TEST_USER_ID ? { platform_role: 'superadmin' } : {}), id }));
    expect((await get(`/members/${memberId}`)).body).toMatchObject(MEMBER_ID_FIELDS);
    expect((await get(`/staff/${staffId}`)).body.national_id).toBe('NATIONAL-1');

    const other = `trainer-${Date.now()}`;
    await db.query("INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'trainer_performance')", [other, gymId]);
    const seen = await get(`/members/${memberId}`).set('x-impersonate-as', other);
    expect(seen.status).toBe(200);
    expect(seen.body).not.toHaveProperty('nif_nie_passport');
    expect((await get(`/staff/${staffId}`).set('x-impersonate-as', other)).body).not.toHaveProperty('national_id');
  });

  it('Front Desk edits a Member without losing anything', async () => {
    await actAs('front_desk');
    const before = (await get(`/members/${memberId}`)).body;
    const res = await request.put(`/members/${memberId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ ...before, date_of_birth: null, phone: '622222222' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ...MEMBER_SHARED, ...MEMBER_ID_FIELDS, phone: '622222222' });
    await db.query('UPDATE members SET phone = ? WHERE id = ?', [MEMBER_SHARED.phone, memberId]);
  });

  it('a Gym Manager still receives every stored column', async () => {
    await actAs('admin');
    const columns = async (table: string) => (await db.query<any>(
      'SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table])).rows.map((r) => r.c);
    const answer = (await get(`/members/${memberId}`)).body;
    // A new column must be declared in domain/personalDataFields.ts: until then nobody receives it.
    expect((await columns('members')).filter((c: string) => !(c in answer)).sort()).toEqual([...MEMBER_UNANSWERED_COLUMNS].sort());
  });
});

describe('the Members App', () => {
  const INTERNAL = ['notes', 'created_by', 'modified_by', 'deleted_by', 'invitation_id', 'access_rights', 'welcomed_at', 'clerk_name_sync_pending'];
  const expectOwnView = (body: any) => {
    expect(body).toMatchObject({ id: memberId, name: 'Member One', email: EMAIL, emergency_contact: 'Member Emergency', ...MEMBER_ID_FIELDS });
    expect(INTERNAL.filter((k) => k in body)).toEqual([]);
  };

  it('never carries the internal fields: linking, profile, phone change and completion', async () => {
    await db.query("DELETE FROM gym_memberships WHERE gym_id = ? AND user_id = ?", [gymId, TEST_USER_ID]);
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [TEST_USER_ID]);
    const send = (method: 'post' | 'patch' | 'put', path: string, body = {}) =>
      request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

    const linked = await send('post', '/me/link');
    expect(linked.status).toBe(200);
    expectOwnView(linked.body);
    expect(linked.body.clerk_user_id).toBe(TEST_USER_ID);

    const profile = await get('/me/profile');
    expect(profile.status).toBe(200);
    expectOwnView(profile.body);
    expect(profile.body.profile_missing_fields).toEqual([]);

    expectOwnView((await send('patch', '/me/profile', { phone: '633333333' })).body);
    const completed = await send('put', '/me/profile/completion', {
      first_name: 'Member', last_name: 'One', phone: '633333333', nif_nie_passport: '12345678Z', gender: 'Woman',
    });
    expect(completed.status).toBe(200);
    expectOwnView(completed.body);

    const { rows } = await db.query<any>('SELECT notes FROM members WHERE id = ?', [memberId]);
    expect(rows[0].notes).toBe('Internal note');
  });
});
