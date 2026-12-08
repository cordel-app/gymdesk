// #4062 — Activities and Calendar Events carry their Name and Description in
// every language. `POST`/`PUT /activity-types` and `/calendar-events` take a
// `translations` map (omitted keeps, a language given blank clears it); every
// read reports the map plus `display_*` for `x-locale`, the base text being the
// fallback; Duplicate copies an Activity's translations; the Calendar and the
// Members App read an Activity's name in the request's language; and a record
// with no translations reads exactly as before.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

// Superadmin: an admin on any gym, and able to act as a member through `x-impersonate-as`.
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: { getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }) },
    })),
  };
});

let gymId: string;
let otherGymId: string;

function call(method: 'get' | 'post' | 'put', path: string, locale?: string, g = gymId) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);
  return locale ? req.set('x-locale', locale) : req;
}

const ES = { es: { name: 'Yoga suave', description: 'Una clase tranquila' } };

beforeAll(async () => {
  gymId = await createTestGym('Activity Translations Gym');
  otherGymId = await createTestGym('Activity Translations Other Gym');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Activity Name and Description in every language (#4062)', () => {
  let activityId: number;

  it('creates an Activity with its translations and reads them back', async () => {
    const res = await call('post', '/activity-types').send({
      name: 'Gentle Yoga', description: 'A calm class', duration_minutes: 60, max_capacity: 10,
      translations: { ...ES, ca: { name: '', description: null } },
    });
    expect(res.status).toBe(201);
    activityId = res.body.id;
    expect(res.body.name).toBe('Gentle Yoga');
    expect(res.body.translations).toEqual(ES);

    const es = await call('get', `/activity-types/${activityId}`, 'es');
    expect(es.body.display_name).toBe('Yoga suave');
    expect(es.body.display_description).toBe('Una clase tranquila');
    // A language with no row falls back to the base (English) text.
    const ca = await call('get', '/activity-types', 'ca');
    const row = ca.body.find((r: any) => r.id === activityId);
    expect(row.display_name).toBe('Gentle Yoga');
    expect(row.translations).toEqual(ES);
  });

  it('a PUT that omits translations keeps them; a language given blank clears it', async () => {
    const keep = await call('put', `/activity-types/${activityId}`).send({ duration_minutes: 45 });
    expect(keep.status).toBe(200);
    expect(keep.body.translations).toEqual(ES);

    const change = await call('put', `/activity-types/${activityId}`).send({
      translations: { es: { name: '', description: null }, ca: { name: 'Ioga suau', description: null } },
    });
    expect(change.status).toBe(200);
    expect(change.body.translations).toEqual({ ca: { name: 'Ioga suau', description: null } });
  });

  it('refuses an unsupported locale', async () => {
    const res = await call('put', `/activity-types/${activityId}`).send({ translations: { fr: { name: 'Yoga doux' } } });
    expect(res.status).toBe(400);
  });

  it('Duplicate copies the translations', async () => {
    const dup = await call('post', `/activity-types/${activityId}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.translations).toEqual({ ca: { name: 'Ioga suau', description: null } });
  });

  it('an Activity with no translations reads its own texts, and another gym cannot reach it', async () => {
    const { insertId } = await db.query(
      "INSERT INTO activity_types (gym_id, name, description, duration_minutes, max_capacity, status) VALUES (?, 'Legacy Spin', 'Old text', 45, 8, 'active')",
      [gymId],
    );
    const res = await call('get', `/activity-types/${insertId}`, 'es');
    expect(res.body.translations).toEqual({});
    expect(res.body.display_name).toBe('Legacy Spin');
    expect(res.body.display_description).toBe('Old text');
    expect((await call('get', `/activity-types/${insertId}`, 'es', otherGymId)).status).toBe(404);
  });

  it("the Calendar reads an occurrence's Activity name in the request's language", async () => {
    const { insertId: eventId } = await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status)
       VALUES (?, 'Gentle Yoga', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 DAY), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), 'scheduled')`,
      [gymId, activityId],
    );
    const ca = await call('get', `/class-sessions/${eventId}`, 'ca');
    expect(ca.status).toBe(200);
    expect(ca.body.class_type_name).toBe('Ioga suau');
    const en = await call('get', `/class-sessions/${eventId}`, 'en');
    expect(en.body.class_type_name).toBe('Gentle Yoga');
  });

  it("the Members App reads the Activity's name in the member's language", async () => {
    const { insertId: memberId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [gymId, 'Translations Member', `act-tr-${Date.now()}@test.com`],
    );
    const res = await call('get', '/me/activity-types', 'ca').set('x-impersonate-as', `member:${memberId}`);
    expect(res.status).toBe(200);
    expect(res.body.find((r: any) => r.id === activityId)?.name).toBe('Ioga suau');
  });
});

describe('Calendar Event Name and Description in every language (#4062)', () => {
  let eventId: number;
  const when = { starts_at: '2027-03-10T10:00', ends_at: '2027-03-10T11:00' };

  it('creates an event with its translations and reports the localized texts', async () => {
    const res = await call('post', '/calendar-events', 'es').send({
      title: 'Open Day', description: 'Come and visit', ...when,
      translations: { es: { name: 'Jornada de puertas abiertas', description: 'Ven a visitarnos' } },
    });
    expect(res.status).toBe(201);
    eventId = res.body.id;
    expect(res.body.title).toBe('Open Day');
    expect(res.body.display_title).toBe('Jornada de puertas abiertas');
    expect(res.body.display_description).toBe('Ven a visitarnos');

    const list = await call('get', '/calendar-events?from=2027-03-01&to=2027-03-31', 'ca');
    const row = list.body.find((r: any) => r.id === eventId);
    expect(row.display_title).toBe('Open Day');
    expect(row.translations).toEqual({ es: { name: 'Jornada de puertas abiertas', description: 'Ven a visitarnos' } });
  });

  it('a PUT that omits translations keeps them; a given map replaces the languages it names', async () => {
    const keep = await call('put', `/calendar-events/${eventId}`).send({ description: 'Visit us' });
    expect(keep.status).toBe(200);
    expect(keep.body.translations.es.name).toBe('Jornada de puertas abiertas');

    const clear = await call('put', `/calendar-events/${eventId}`).send({ translations: { es: { name: '', description: null } } });
    expect(clear.status).toBe(200);
    expect(clear.body.translations).toEqual({});
  });

  it('is not readable from another gym', async () => {
    expect((await call('get', `/calendar-events/${eventId}`, 'es', otherGymId)).status).toBe(404);
  });
});
