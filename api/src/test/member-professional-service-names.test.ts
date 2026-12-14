// #4392 — Admin → Members → [Member] → Professional Services names each service in the
// viewer's profile language: the balance list (wallet) and the schedule's entries, through
// #4386's one fallback order (profile language, then English, then the first other language).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let gymId: string;
let memberId: number;
let ptId: number;
let ptName: string;
let massageName: string;
let activityName: string;

const h = (locale: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': locale });

beforeAll(async () => {
  gymId = await createTestGym('PS Names Gym');
  await createTestMembership(gymId, 'admin');
  memberId = (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'PS Member', `ps-${uniq()}@test.com`])).insertId;

  const service = async (name: string) => {
    const id = (await db.query(
      'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)',
      [gymId, name])).insertId;
    await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
      [gymId, id]);
    return id;
  };
  ptName = `Personal Training ${uniq()}`;
  massageName = `Massage ${uniq()}`;
  ptId = await service(ptName);
  const massageId = await service(massageName);
  await db.query('INSERT INTO professional_service_translations (professional_service_id, locale, name) VALUES (?, ?, ?)',
    [ptId, 'es', `Entrenamiento ${ptName}`]);
  await db.query('INSERT INTO professional_service_translations (professional_service_id, locale, name) VALUES (?, ?, ?)',
    [massageId, 'ca', `Massatge ${massageName}`]);

  // An Activity with the service's own base name stays as it is: only service name fields move.
  activityName = ptName;
  const at = (await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, max_capacity) VALUES (?, ?, 60, 1)`,
    [gymId, activityName])).insertId;
  await db.query(
    `INSERT INTO member_recurring_slots
       (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id, professional_service_id, center_id, created_by)
     VALUES (?, ?, 1, '10:00:00', '11:00:00', ?, ?, NULL, 'Test')`,
    [gymId, memberId, at, ptId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Member → Professional Services balance list', () => {
  it('names each service in the profile language, English where it has none', async () => {
    const res = await request.get(`/members/${memberId}/professional-services/wallet`).set(h('es'));
    expect(res.status).toBe(200);
    const names = res.body.map((r: any) => r.name);
    expect(names).toContain(`Entrenamiento ${ptName}`);
    expect(names).toContain(massageName);
  });

  it('uses the other supported language the viewer reads in, and English as is', async () => {
    const ca = await request.get(`/members/${memberId}/professional-services/wallet`).set(h('ca'));
    expect(ca.body.map((r: any) => r.name)).toEqual(expect.arrayContaining([ptName, `Massatge ${massageName}`]));
    const en = await request.get(`/members/${memberId}/professional-services/wallet`).set(h('en'));
    expect(en.body.map((r: any) => r.name)).toEqual(expect.arrayContaining([ptName, massageName]));
  });
});

describe('Member → Professional Services schedule entries', () => {
  it('names the entry\'s service in the profile language and leaves the Activity\'s name alone', async () => {
    const res = await request.get(`/members/${memberId}/personal-training-slots/entries`).set(h('es'));
    expect(res.status).toBe(200);
    const entry = res.body.entries.find((e: any) => Number(e.professional_service_id) === ptId);
    expect(entry.professional_service_name).toBe(`Entrenamiento ${ptName}`);
    expect(entry.activity_type_name).toBe(activityName);
  });

  it('keeps the stored service name', async () => {
    const { rows } = await db.query<{ name: string }>('SELECT name FROM professional_services WHERE id = ?', [ptId]);
    expect(rows[0].name).toBe(ptName);
  });
});
