// #3801 — Settings → Gym Settings → Default Welcome Message (`/system/gym-settings`)
// and its locale-resolved read for Home's Welcome Member modal (`/welcome-message`).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let trainerGymId: string;
let accountantGymId: string;

const h = (gid: string, locale?: string) => ({
  Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid, ...(locale ? { 'x-locale': locale } : {}),
});

beforeAll(async () => {
  gymId = await createTestGym('Welcome Default Gym');
  otherGymId = await createTestGym('Welcome Default Other Gym');
  trainerGymId = await createTestGym('Welcome Default Trainer Gym');
  accountantGymId = await createTestGym('Welcome Default Accountant Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(trainerGymId, 'trainer_performance');
  await createTestMembership(accountantGymId, 'accountant');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /system/gym-settings', () => {
  it('401 unauthenticated, 403 for a role without SYSTEM', async () => {
    expect((await request.get('/system/gym-settings').set('x-gym-id', gymId)).status).toBe(401);
    expect((await request.get('/system/gym-settings').set(h(trainerGymId))).status).toBe(403);
  });

  it('reads an empty default before anything is configured', async () => {
    const res = await request.get('/system/gym-settings').set(h(gymId));
    expect(res.status).toBe(200);
    expect(res.body.welcome_message).toEqual({ icon: null, title: null, body: null, translations: {} });
  });
});

describe('PUT /system/gym-settings/welcome-message', () => {
  it('403 for a role that cannot write SYSTEM', async () => {
    const res = await request.put('/system/gym-settings/welcome-message').set(h(trainerGymId)).send({ title: 'x' });
    expect(res.status).toBe(403);
  });

  it('400 on an unknown icon, an over-long title, the base locale or an unsupported locale in translations', async () => {
    for (const body of [
      { icon: 'rocket' },
      { title: 'x'.repeat(121) },
      { translations: { en: { title: 'Hi', body: 'x' } } },
      { translations: { xx: { title: 'Hi', body: 'x' } } },
      { translations: { es: 'Hola' } },
    ]) {
      const res = await request.put('/system/gym-settings/welcome-message').set(h(gymId)).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('persists icon, base text and translations for this gym only', async () => {
    const res = await request.put('/system/gym-settings/welcome-message').set(h(gymId)).send({
      icon: 'dumbbell',
      title: '  Welcome!  ',
      body: 'Glad to have you.',
      translations: { es: { title: '¡Bienvenido!', body: 'Nos alegra tenerte.' }, ca: { title: 'Benvingut!', body: '' } },
    });
    expect(res.status).toBe(200);
    expect(res.body.welcome_message).toEqual({
      icon: 'dumbbell',
      title: 'Welcome!',
      body: 'Glad to have you.',
      translations: {
        es: { title: '¡Bienvenido!', body: 'Nos alegra tenerte.' },
        ca: { title: 'Benvingut!', body: null },
      },
    });

    const again = await request.get('/system/gym-settings').set(h(gymId));
    expect(again.body.welcome_message.title).toBe('Welcome!');
    expect(again.body.welcome_message.translations.es.title).toBe('¡Bienvenido!');

    const other = await request.get('/system/gym-settings').set(h(otherGymId));
    expect(other.body.welcome_message).toEqual({ icon: null, title: null, body: null, translations: {} });
  });

  it('keeps what a write omits, and clears the icon and translations explicitly', async () => {
    const keep = await request.put('/system/gym-settings/welcome-message').set(h(gymId)).send({ body: 'See you soon.' });
    expect(keep.status).toBe(200);
    expect(keep.body.welcome_message.icon).toBe('dumbbell');
    expect(keep.body.welcome_message.title).toBe('Welcome!');
    expect(keep.body.welcome_message.body).toBe('See you soon.');
    expect(Object.keys(keep.body.welcome_message.translations).sort()).toEqual(['ca', 'es']);

    const cleared = await request.put('/system/gym-settings/welcome-message').set(h(otherGymId))
      .send({ icon: 'bell', title: 'Hello', body: 'Hi', translations: { es: { title: 'Hola', body: 'Hola' } } });
    expect(cleared.status).toBe(200);
    const none = await request.put('/system/gym-settings/welcome-message').set(h(otherGymId))
      .send({ icon: null, translations: {} });
    expect(none.body.welcome_message.icon).toBeNull();
    expect(none.body.welcome_message.translations).toEqual({});
    expect(none.body.welcome_message.title).toBe('Hello');
  });
});

describe('GET /welcome-message (the Welcome Member pre-fill)', () => {
  it('401 unauthenticated, 403 for a role that cannot send a communication', async () => {
    expect((await request.get('/welcome-message').set('x-gym-id', gymId)).status).toBe(401);
    expect((await request.get('/welcome-message').set(h(accountantGymId))).status).toBe(403);
  });

  it('resolves each field in the request locale, falling back to the base text field by field', async () => {
    const es = await request.get('/welcome-message').set(h(gymId, 'es'));
    expect(es.status).toBe(200);
    expect(es.body).toEqual({ icon: 'dumbbell', title: '¡Bienvenido!', body: 'Nos alegra tenerte.' });

    // `ca` has a title and a blank body: the body falls back to the base text.
    const ca = await request.get('/welcome-message').set(h(gymId, 'ca'));
    expect(ca.body).toEqual({ icon: 'dumbbell', title: 'Benvingut!', body: 'See you soon.' });

    const en = await request.get('/welcome-message').set(h(gymId, 'en'));
    expect(en.body).toEqual({ icon: 'dumbbell', title: 'Welcome!', body: 'See you soon.' });
  });

  it('a gym with no default answers nulls, and a trainer (who may send) may read it', async () => {
    const res = await request.get('/welcome-message').set(h(trainerGymId));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ icon: null, title: null, body: null });
  });

  it('is refused while the staff communications flag is off', async () => {
    const FLAG = 'membership.staff_communications';
    await db.query(
      `INSERT INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 0, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE enabled = 0`, [FLAG],
    );
    invalidateFeatureFlagsCache();
    try {
      expect((await request.get('/welcome-message').set(h(gymId))).status).toBe(403);
    } finally {
      await db.query(`UPDATE feature_flags SET enabled = 1 WHERE feature_key = ?`, [FLAG]);
      invalidateFeatureFlagsCache();
    }
  });
});
