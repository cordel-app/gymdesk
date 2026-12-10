// #4218 — a gym's Default Language: `GET`/`PUT /system/localization` carry
// `default_member_locale`, and `POST /members` gives a new Member that language
// unless the request names one. Existing members are never touched.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const email = (tag: string) => `${tag}-${Date.now()}-${++seq}@default-locale.test`;

beforeAll(async () => {
  gymId = await createTestGym('Default Locale Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Default Locale Other Gym');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const as = (gym: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });
const put = (gym: string, body: Record<string, unknown>) => request.put('/system/localization').set(as(gym)).send(body);
const createMember = (gym: string, body: Record<string, unknown>) =>
  request.post('/members').set(as(gym)).send({ name: 'New Member', email: email('m'), ...body });

describe('Default Language setting (#4218)', () => {
  it('requires authentication', async () => {
    expect((await request.put('/system/localization').send({ default_member_locale: 'es' })).status).toBe(401);
  });

  it('is not configured for an existing gym and offers the supported languages', async () => {
    const res = await request.get('/system/localization').set(as(gymId));
    expect(res.status).toBe(200);
    expect(res.body.default_member_locale).toBeNull();
    expect(res.body.supported_locales).toEqual(expect.arrayContaining(['en', 'es', 'ca']));
  });

  it('with no default configured a new member gets no preferred language (current behaviour)', async () => {
    const res = await createMember(gymId, {});
    expect(res.status).toBe(201);
    expect(res.body.preferred_locale).toBeNull();
  });

  it('refuses an unsupported language and stores nothing', async () => {
    const res = await put(gymId, { default_member_locale: 'fr' });
    expect(res.status).toBe(400);
    const { rows } = await db.query<any>('SELECT default_member_locale FROM gyms WHERE id = ?', [gymId]);
    expect(rows[0].default_member_locale).toBeNull();
  });

  it('saves per gym, and a new member takes the gym default', async () => {
    const before = await createMember(gymId, {});
    const saved = await put(gymId, { default_member_locale: 'ca' });
    expect(saved.status).toBe(200);
    expect(saved.body.default_member_locale).toBe('ca');
    expect((await request.get('/system/localization').set(as(otherGymId))).body.default_member_locale).toBeNull();

    const res = await createMember(gymId, {});
    expect(res.status).toBe(201);
    expect(res.body.preferred_locale).toBe('ca');

    // The existing member is untouched.
    const { rows } = await db.query<any>('SELECT preferred_locale FROM members WHERE id = ?', [before.body.id]);
    expect(rows[0].preferred_locale).toBeNull();
  });

  it('an explicit language at creation outranks the gym default; an unsupported one is a 400', async () => {
    await put(gymId, { default_member_locale: 'ca' });
    const res = await createMember(gymId, { preferred_locale: 'en' });
    expect(res.status).toBe(201);
    expect(res.body.preferred_locale).toBe('en');
    expect((await createMember(gymId, { preferred_locale: 'fr' })).status).toBe(400);
  });

  it('changing the default does not move members created before', async () => {
    await put(gymId, { default_member_locale: 'ca' });
    const created = await createMember(gymId, {});
    await put(gymId, { default_member_locale: 'es' });
    const { rows } = await db.query<any>('SELECT preferred_locale FROM members WHERE id = ?', [created.body.id]);
    expect(rows[0].preferred_locale).toBe('ca');
    expect((await createMember(gymId, {})).body.preferred_locale).toBe('es');
  });

  it('can be cleared back to not configured', async () => {
    const res = await put(gymId, { default_member_locale: null });
    expect(res.body.default_member_locale).toBeNull();
    expect((await createMember(gymId, {})).body.preferred_locale).toBeNull();
  });
});
