// #4629: a gym's own native app — the app id and URL scheme Cordel sets on a gym,
// the public branding a signed-out app reads, and the lock that keeps a gym's
// app on that gym (tenantContext and GET /me/gyms).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const platformRole = { value: null as string | null };

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: platformRole.value ? { platform_role: platformRole.value } : {},
          fullName: 'Test User', firstName: 'Test', lastName: 'User',
          emailAddresses: [], primaryEmailAddressId: null,
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const APP_ID = `com.example.gymapp${Date.now()}`;
const OTHER_APP_ID = `com.example.other${Date.now()}`;
let appGym: string;
let otherGym: string;
let outsideGym: string;

beforeAll(async () => {
  appGym = await createTestGym('Mobile App Gym');
  otherGym = await createTestGym('Other Gym');
  outsideGym = await createTestGym('Gym Without The Caller');
  // The caller belongs to the app's gym and to another gym, not to the third.
  await createTestMembership(appGym, 'admin');
  await createTestMembership(otherGym, 'admin');
  await db.query('UPDATE gyms SET mobile_app_id = ?, mobile_app_scheme = ? WHERE id = ?', [APP_ID, 'com.example.gymapp', appGym]);
});

beforeEach(() => { platformRole.value = null; });

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

function asSuperadmin() { platformRole.value = 'superadmin'; }

describe('PUT /platform/gyms/:id — the gym\'s own app', () => {
  it('is superadmin only', async () => {
    const res = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ mobile_app_id: OTHER_APP_ID });
    expect(res.status).toBe(403);
  });

  it('stores, reports and clears the app id and scheme', async () => {
    asSuperadmin();
    const set = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ mobile_app_id: ` ${OTHER_APP_ID} `, mobile_app_scheme: 'com.example.other' });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ mobile_app_id: OTHER_APP_ID, mobile_app_scheme: 'com.example.other' });

    // A body that does not name them keeps them.
    const kept = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ description: 'Kept' });
    expect(kept.body).toMatchObject({ mobile_app_id: OTHER_APP_ID, mobile_app_scheme: 'com.example.other' });

    const cleared = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ mobile_app_id: null, mobile_app_scheme: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ mobile_app_id: null, mobile_app_scheme: null });
  });

  it.each([
    { mobile_app_id: 'noseparator' },
    { mobile_app_id: 'com.example.with space' },
    { mobile_app_id: '1com.example.app' },
    { mobile_app_id: 42 },
    { mobile_app_scheme: 'Upper.Case' },
    { mobile_app_scheme: 'bad scheme' },
  ])('refuses a malformed value %o with 400', async (body) => {
    asSuperadmin();
    const res = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER).send(body);
    expect(res.status).toBe(400);
    // The code is what the admin form translates; the English text is only a fallback.
    expect(res.body.code).toBe('mobile_app_id' in body ? 'invalid_mobile_app_id' : 'invalid_mobile_app_scheme');
  });

  it('refuses a scheme written as a URL prefix or with an underscore, naming the code', async () => {
    asSuperadmin();
    for (const mobile_app_scheme of ['eforge://', 'com.cordel_eforge']) {
      const res = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER).send({ mobile_app_scheme });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_mobile_app_scheme');
    }
  });

  it('refuses an app id another gym already owns with 409', async () => {
    asSuperadmin();
    const res = await request.put(`/platform/gyms/${otherGym}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ mobile_app_id: APP_ID });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('mobile_app_id_taken');
  });
});

describe('GET /public/mobile-apps/:appId/branding', () => {
  it('answers the gym, its scheme and its theme to a signed-out caller', async () => {
    const res = await request.get(`/public/mobile-apps/${APP_ID}/branding`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ gym_id: appGym, gym_name: 'Mobile App Gym', mobile_app_scheme: 'com.example.gymapp' });
    expect(res.body).toHaveProperty('theme');
    expect(Object.keys(res.body).sort()).toEqual(['gym_id', 'gym_name', 'mobile_app_scheme', 'theme']);
    expect(res.headers['cache-control']).toMatch(/max-age=/);
  });

  it('is a 404 for an app no gym owns and for a malformed id', async () => {
    expect((await request.get(`/public/mobile-apps/com.example.nobody${Date.now()}/branding`)).status).toBe(404);
    expect((await request.get('/public/mobile-apps/not-an-app/branding')).status).toBe(404);
  });
});

describe('GET /public/mobile-apps/by-gym/:gymId (#4636)', () => {
  it('answers the scheme of a gym that has its own app', async () => {
    const res = await request.get(`/public/mobile-apps/by-gym/${appGym}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mobile_app_scheme: 'com.example.gymapp' });
  });

  it('is a 404 for a gym with no app of its own and for a malformed id', async () => {
    expect((await request.get(`/public/mobile-apps/by-gym/${outsideGym}`)).status).toBe(404);
    expect((await request.get('/public/mobile-apps/by-gym/not-a-gym')).status).toBe(404);
  });
});

describe('a gym\'s own app stays on its gym', () => {
  it('refuses a tenant request for another gym with 403 mobile_app_gym_mismatch', async () => {
    const res = await request.get('/members').set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGym).set('x-mobile-app-id', APP_ID);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('mobile_app_gym_mismatch');
  });

  it('refuses a superadmin too', async () => {
    asSuperadmin();
    const res = await request.get('/members').set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', outsideGym).set('x-mobile-app-id', APP_ID);
    expect(res.status).toBe(403);
  });

  it('lets a request for the app\'s own gym through', async () => {
    const res = await request.get('/members').set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', appGym).set('x-mobile-app-id', APP_ID);
    expect(res.status).toBe(200);
  });

  it('changes nothing for an app no gym owns, or for no app at all', async () => {
    const unmapped = await request.get('/members').set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGym).set('x-mobile-app-id', `com.example.generic${Date.now()}`);
    expect(unmapped.status).toBe(200);
    const none = await request.get('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGym);
    expect(none.status).toBe(200);
  });

  it('GET /me/gyms lists only the app\'s gym', async () => {
    const all = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER);
    const ids = all.body.map((g: { id: string }) => g.id);
    expect(ids).toEqual(expect.arrayContaining([appGym, otherGym]));

    const fromApp = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER).set('x-mobile-app-id', APP_ID);
    expect(fromApp.status).toBe(200);
    expect(fromApp.body.map((g: { id: string }) => g.id)).toEqual([appGym]);
  });

  it('GET /me/gyms is empty for a person who is not in the app\'s gym', async () => {
    await db.query('UPDATE gyms SET mobile_app_id = NULL WHERE id = ?', [appGym]);
    await db.query('UPDATE gyms SET mobile_app_id = ? WHERE id = ?', [OTHER_APP_ID, outsideGym]);
    try {
      const res = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER).set('x-mobile-app-id', OTHER_APP_ID);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    } finally {
      await db.query('UPDATE gyms SET mobile_app_id = NULL WHERE id = ?', [outsideGym]);
      await db.query('UPDATE gyms SET mobile_app_id = ? WHERE id = ?', [APP_ID, appGym]);
    }
  });
});
