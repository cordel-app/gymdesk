// #4580 — a gym's Application Modules (Cordel → Gyms → [Gym] → Modules).
//
// Scenarios from the issue: each module is switched per gym and persists; a
// disabled module's sections are refused by the API and reported off in the
// flag map both apps read, for that gym only; switching it back on brings them
// back; no data is deleted; unrelated functionality is unchanged.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache, invalidateGymModulesCache } from '../infra/featureFlags';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

// The caller is a plain user unless a test says otherwise; `asSuperadmin()`
// makes the next Clerk lookups a superadmin's.
const caller = vi.hoisted(() => ({ superadmin: false }));
const mockGetUser = vi.hoisted(() =>
  vi.fn().mockImplementation(async () => ({
    publicMetadata: caller.superadmin ? { platform_role: 'superadmin' } : {},
    fullName: caller.superadmin ? 'Super Admin' : 'Gym User',
    firstName: 'Test',
    lastName: 'User',
  })),
);

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: mockGetUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: {
        getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }),
      },
    })),
  };
});

let staffGym: string;   // TEST_USER_ID is its admin
let otherGym: string;   // TEST_USER_ID is its admin too; its modules are never touched
let memberGym: string;  // TEST_USER_ID is a Member of it
let foreignGym: string; // TEST_USER_ID has no access to it

async function setModules(gymId: string, modules: Record<string, unknown>) {
  caller.superadmin = true;
  try {
    return await request.put(`/platform/gyms/${gymId}`).set('Authorization', TEST_AUTH_HEADER).send({ modules });
  } finally {
    caller.superadmin = false;
  }
}

const asStaff = (gymId: string) => (r: ReturnType<typeof request.get>) =>
  r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

function flagsFor(gymId?: string) {
  const r = request.get('/feature-flags').set('Authorization', TEST_AUTH_HEADER);
  return gymId ? r.set('x-gym-id', gymId) : r;
}

let flagsOff: string[] = [];

beforeAll(async () => {
  staffGym = await createTestGym('Modules Staff Gym');
  otherGym = await createTestGym('Modules Other Gym');
  memberGym = await createTestGym('Modules Member Gym');
  foreignGym = await createTestGym('Modules Foreign Gym');
  await createTestMembership(staffGym, 'admin');
  await createTestMembership(otherGym, 'admin');
  await createTestMembership(memberGym, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Module Member', ?, ?)`,
    [memberGym, `modules-member-${Date.now()}@test.com`, TEST_USER_ID],
  );
  // Every platform flag on, whatever another file left behind in this DB.
  // The ones that were off are put back in `afterAll`: Finance's are seeded off (#4828).
  const { rows: off } = await db.query<{ feature_key: string }>('SELECT feature_key FROM feature_flags WHERE enabled = 0');
  flagsOff = off.map((r) => r.feature_key);
  await db.query('UPDATE feature_flags SET enabled = 1');
  invalidateFeatureFlagsCache();
  invalidateGymModulesCache();
});

afterAll(async () => {
  for (const key of flagsOff) await db.query('UPDATE feature_flags SET enabled = 0 WHERE feature_key = ?', [key]);
  await cleanupTestGyms();
  await db.end();
});

describe('Cordel → Gyms → [Gym] → Modules', () => {
  it('reports every module on for a gym that never changed them', async () => {
    caller.superadmin = true;
    const res = await request.get(`/platform/gyms/${staffGym}`).set('Authorization', TEST_AUTH_HEADER);
    caller.superadmin = false;
    expect(res.status).toBe(200);
    expect(res.body.modules).toEqual({
      training: true, nutrition: true, calendar: true, bookings: true, products: true, goals: true,
    });
    expect(res.body).not.toHaveProperty('disabled_modules');
  });

  it('saves each toggle independently and persists it per gym', async () => {
    const res = await setModules(staffGym, { training: false, goals: false });
    expect(res.status).toBe(200);
    expect(res.body.modules).toMatchObject({ training: false, goals: false, nutrition: true, calendar: true });

    // A module the body does not name keeps its state.
    const next = await setModules(staffGym, { goals: true });
    expect(next.body.modules).toMatchObject({ training: false, goals: true });

    const { rows } = await db.query<{ disabled_modules: unknown }>('SELECT disabled_modules FROM gyms WHERE id = ?', [staffGym]);
    expect(rows[0].disabled_modules).toEqual(['training']);
    const { rows: other } = await db.query<{ disabled_modules: unknown }>('SELECT disabled_modules FROM gyms WHERE id = ?', [otherGym]);
    expect(other[0].disabled_modules).toBeNull();
  });

  it('refuses an unknown module or a non-boolean toggle', async () => {
    expect((await setModules(staffGym, { payments: false })).status).toBe(400);
    expect((await setModules(staffGym, { training: 'no' })).status).toBe(400);
  });

  it('is Cordel-only: a gym admin cannot change it', async () => {
    const res = await request.put(`/platform/gyms/${staffGym}`).set('Authorization', TEST_AUTH_HEADER).send({ modules: { training: true } });
    expect(res.status).toBe(403);
  });
});

describe('a disabled module is hidden for that gym only', () => {
  it('the flag map of the gym reports its keys off; another gym and the platform map are unchanged', async () => {
    await setModules(staffGym, { training: false });

    const mine = await flagsFor(staffGym);
    expect(mine.status).toBe(200);
    expect(mine.body.training).toBe(false);
    expect(mine.body['training.exercises']).toBe(false);
    expect(mine.body['membership.members.training_plan']).toBe(false);
    expect(mine.body['member_web.my_products']).toBe(false);
    expect(mine.body['nutrition.nutrition_plans']).toBe(true);

    expect((await flagsFor(otherGym)).body['training.exercises']).toBe(true);
    expect((await flagsFor()).body['training.exercises']).toBe(true);
  });

  it('a gym the caller has no access to is answered the platform map', async () => {
    await setModules(foreignGym, { nutrition: false });
    const res = await flagsFor(foreignGym);
    expect(res.status).toBe(200);
    expect(res.body['nutrition.nutrition_plans']).toBe(true);
  });

  it('the API refuses the disabled module in that gym and serves it in another', async () => {
    await setModules(staffGym, { training: false });
    expect((await asStaff(staffGym)(request.get('/exercises'))).status).toBe(403);
    expect((await asStaff(otherGym)(request.get('/exercises'))).status).toBe(200);
    // Unrelated functionality is unchanged.
    expect((await asStaff(staffGym)(request.get('/members'))).status).toBe(200);
  });

  it('switching the module back on makes it available again', async () => {
    await setModules(staffGym, { training: true });
    expect((await asStaff(staffGym)(request.get('/exercises'))).status).toBe(200);
    expect((await flagsFor(staffGym)).body['training.exercises']).toBe(true);
  });

  it('deletes no data: a row created before the module went off is there when it comes back', async () => {
    const { insertId } = await db.query(
      `INSERT INTO exercises (gym_id, name, status) VALUES (?, 'Module Squat', 'active')`,
      [staffGym],
    );
    await setModules(staffGym, { training: false });
    await setModules(staffGym, { training: true });
    const { rows } = await db.query('SELECT id FROM exercises WHERE id = ? AND gym_id = ?', [insertId, staffGym]);
    expect(rows).toHaveLength(1);
  });

  it('Members App: a disabled module is refused on the member routes', async () => {
    await setModules(memberGym, { nutrition: false, goals: false });
    const asMember = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', memberGym);
    expect((await asMember('/me/nutrition-plan')).status).toBe(403);
    expect((await asMember('/me/personal-goals')).status).toBe(403);
    const flags = await flagsFor(memberGym);
    expect(flags.body['member_web.my_nutrition']).toBe(false);
    expect(flags.body['member_web.my_goals']).toBe(false);
    expect(flags.body['member_web.my_bookings']).toBe(true);

    await setModules(memberGym, { nutrition: true, goals: true });
    expect((await asMember('/me/nutrition-plan')).status).toBe(200);
  });

  it('Products: the catalogue stays readable for the Plan editor while its screens and the member cart are off', async () => {
    await setModules(staffGym, { products: false });
    const flags = await flagsFor(staffGym);
    expect(flags.body['financials.products']).toBe(false);
    expect(flags.body['membership.members.purchases']).toBe(false);
    expect((await asStaff(staffGym)(request.get('/products'))).status).toBe(200);

    await setModules(memberGym, { products: false });
    const cart = await request.get('/me/cart/purchases').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', memberGym);
    expect(cart.status).toBe(403);
    await setModules(memberGym, { products: true });
    await setModules(staffGym, { products: true });
  });

  it('Calendar: the calendar and the bookings that live on it are hidden, Home included', async () => {
    await setModules(staffGym, { calendar: false });
    expect((await asStaff(staffGym)(request.get('/calendar-events'))).status).toBe(403);
    const flags = await flagsFor(staffGym);
    expect(flags.body['calendar.calendar']).toBe(false);
    expect(flags.body['membership.members.bookings']).toBe(false);
    const home = await asStaff(staffGym)(request.get('/dashboard/home'));
    expect(home.status).toBe(200);
    expect(home.body.access.classes).toBe(false);

    await setModules(staffGym, { calendar: true });
    const back = await asStaff(staffGym)(request.get('/dashboard/home'));
    expect(back.body.access.classes).toBe(true);
  });
});
