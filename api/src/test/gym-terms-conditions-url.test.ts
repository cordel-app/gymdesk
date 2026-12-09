// #4192: a gym's Terms & Conditions URL — required for a new gym, editable from
// Cordel and from Settings → Gym Settings, never cleared, and reported to the
// Members App by `GET /me/gyms`.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, GYM_REGISTRATION_FIELDS, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

const createdGymIds: string[] = [];
const platformRole = { value: 'superadmin' as string | null };

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: platformRole.value ? { platform_role: platformRole.value } : {},
          fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
          emailAddresses: [], primaryEmailAddressId: null,
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

let legacyGymId: string;

beforeAll(async () => {
  legacyGymId = await createTestGym('Terms Legacy Gym');
  await createTestMembership(legacyGymId, 'admin');
});

afterAll(async () => {
  if (createdGymIds.length > 0) {
    const marks = createdGymIds.map(() => '?').join(',');
    await db.query(`DELETE FROM tax_rates WHERE gym_id IN (${marks})`, createdGymIds);
    await db.query(`DELETE FROM gyms WHERE id IN (${marks})`, createdGymIds);
  }
  await cleanupTestGyms();
  await db.end();
});

async function create(body: Record<string, unknown>) {
  const res = await request.post('/platform/gyms').set('Authorization', TEST_AUTH_HEADER).send(body);
  if (res.status === 201 && res.body?.id) createdGymIds.push(res.body.id);
  return res;
}

async function storedUrl(gymId: string): Promise<string | null> {
  const { rows } = await db.query<{ terms_conditions_url: string | null }>(
    'SELECT terms_conditions_url FROM gyms WHERE id = ?', [gymId],
  );
  return rows[0].terms_conditions_url;
}

describe('POST /platform/gyms', () => {
  it('refuses a gym without a Terms & Conditions URL', async () => {
    const { terms_conditions_url: _omit, ...rest } = GYM_REGISTRATION_FIELDS;
    const res = await create({ ...rest, name: `No Terms Gym ${Date.now()}` });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/terms_conditions_url/);
  });

  it.each(['', '   ', 'gym.example/terms', 'ftp://gym.example/terms', 'javascript:alert(1)', 'https://'])(
    'refuses %j',
    async (url) => {
      const res = await create({ ...GYM_REGISTRATION_FIELDS, terms_conditions_url: url, name: `Bad Terms ${Date.now()}` });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/terms_conditions_url/);
    },
  );

  it('persists the URL against the new gym', async () => {
    const res = await create({ ...GYM_REGISTRATION_FIELDS, terms_conditions_url: 'https://new.example/terms?v=2', name: `Terms Gym ${Date.now()}` });
    expect(res.status).toBe(201);
    expect(res.body.terms_conditions_url).toBe('https://new.example/terms?v=2');
    expect(await storedUrl(res.body.id)).toBe('https://new.example/terms?v=2');
  });
});

describe('PUT /platform/gyms/:id', () => {
  it('lets a gym created before #4192 be edited without a URL, and sets one', async () => {
    const plain = await request.put(`/platform/gyms/${legacyGymId}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ description: 'still fine' });
    expect(plain.status).toBe(200);
    expect(await storedUrl(legacyGymId)).toBeNull();

    const set = await request.put(`/platform/gyms/${legacyGymId}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ terms_conditions_url: 'https://legacy.example/terms' });
    expect(set.status).toBe(200);
    expect(set.body.terms_conditions_url).toBe('https://legacy.example/terms');
  });

  it('refuses to clear or break a URL on file and writes nothing', async () => {
    const before = await storedUrl(legacyGymId);
    for (const bad of [null, '', 'not a url']) {
      const res = await request.put(`/platform/gyms/${legacyGymId}`).set('Authorization', TEST_AUTH_HEADER)
        .send({ name: 'Should Not Save', terms_conditions_url: bad });
      expect(res.status).toBe(400);
    }
    expect(await storedUrl(legacyGymId)).toBe(before);
  });
});

describe('Settings → Gym Settings', () => {
  it('reads and writes the URL for the gym in the header only', async () => {
    const otherGymId = await createTestGym('Terms Other Gym');
    const put = await request.put('/system/gym-settings/terms-conditions-url')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', legacyGymId)
      .send({ terms_conditions_url: 'https://settings.example/terms' });
    expect(put.status).toBe(200);
    expect(put.body.terms_conditions_url).toBe('https://settings.example/terms');

    const get = await request.get('/system/gym-settings').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', legacyGymId);
    expect(get.status).toBe(200);
    expect(get.body.terms_conditions_url).toBe('https://settings.example/terms');
    expect(await storedUrl(otherGymId)).toBeNull();
  });

  it('refuses a blank, missing or non-HTTP(S) URL', async () => {
    for (const body of [{}, { terms_conditions_url: '' }, { terms_conditions_url: null }, { terms_conditions_url: 'mailto:a@b.c' }]) {
      const res = await request.put('/system/gym-settings/terms-conditions-url')
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', legacyGymId).send(body);
      expect(res.status).toBe(400);
    }
    expect(await storedUrl(legacyGymId)).toBe('https://settings.example/terms');
  });

  it('is a SYSTEM write: a role without it is refused', async () => {
    platformRole.value = null;
    try {
      const gymId = await createTestGym('Terms Front Desk Gym');
      await createTestMembership(gymId, 'front_desk');
      const res = await request.put('/system/gym-settings/terms-conditions-url')
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
        .send({ terms_conditions_url: 'https://desk.example/terms' });
      expect(res.status).toBe(403);
      expect(await storedUrl(gymId)).toBeNull();
    } finally {
      platformRole.value = 'superadmin';
    }
  });

  it('is reported to the Members App by GET /me/gyms', async () => {
    const res = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    const gym = res.body.find((g: any) => g.id === legacyGymId);
    expect(gym?.terms_conditions_url).toBe('https://settings.example/terms');
  });
});
