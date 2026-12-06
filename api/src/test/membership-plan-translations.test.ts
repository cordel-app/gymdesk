// #3983 — a Membership Plan's Name and Description in English, Spanish and
// Catalan, stored the Products way (#2254), and the Assigned Plan reads naming
// the Plan in the request's language.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request } from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
let otherGym: string;
const h = (gym = gymId) => ({ 'x-gym-id': gym, Authorization: TEST_AUTH_HEADER });

beforeAll(async () => {
  gymId = await createTestGym('Plan Translations Gym');
  await createTestMembership(gymId, 'admin');
  otherGym = await createTestGym('Plan Translations Other Gym');
  await createTestMembership(otherGym, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Membership Plan translations', () => {
  it('stores per-locale text on create, resolves the request locale and falls back to the base text', async () => {
    const name = uniq('Unlimited');
    const created = await request.post('/membership-plans').set(h()).send({
      name, description: 'Train any day',
      translations: { es: { name: 'Ilimitado', description: 'Entrena cualquier día' } },
    });
    expect(created.status).toBe(201);
    expect(created.body.translations.es).toEqual({ name: 'Ilimitado', description: 'Entrena cualquier día' });
    expect(created.body.name).toBe(name);

    const es = await request.get(`/membership-plans/${created.body.id}`).set(h()).set('x-locale', 'es');
    expect(es.body.display_name).toBe('Ilimitado');
    expect(es.body.display_description).toBe('Entrena cualquier día');
    const ca = await request.get(`/membership-plans/${created.body.id}`).set(h()).set('x-locale', 'ca');
    expect(ca.body.display_name).toBe(name);
    expect(ca.body.display_description).toBe('Train any day');

    // The name search matches a translation too.
    const found = await request.get('/membership-plans').set(h()).query({ q: 'Ilimitado' });
    expect(found.status).toBe(200);
    expect(found.body.map((r: any) => r.id)).toContain(created.body.id);
    // Another gym never sees it.
    expect((await request.get(`/membership-plans/${created.body.id}`).set(h(otherGym))).status).toBe(404);
  });

  it('keeps translations when omitted, clears a blanked locale and refuses an unknown one', async () => {
    const created = await request.post('/membership-plans').set(h()).send({
      name: uniq('Morning'), translations: { es: { name: 'Mañanas' }, ca: { name: 'Matins' } },
    });
    const id = created.body.id;

    const keep = await request.put(`/membership-plans/${id}`).set(h()).send({ description: 'Before noon' });
    expect(keep.status).toBe(200);
    expect(keep.body.translations).toEqual({ es: { name: 'Mañanas', description: null }, ca: { name: 'Matins', description: null } });

    const cleared = await request.put(`/membership-plans/${id}`).set(h()).send({
      translations: { es: { name: 'Mañanas', description: 'Antes del mediodía' }, ca: { name: '' } },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.translations).toEqual({ es: { name: 'Mañanas', description: 'Antes del mediodía' } });

    const bad = await request.put(`/membership-plans/${id}`).set(h()).send({ translations: { fr: { name: 'Matin' } } });
    expect(bad.status).toBe(400);
    const { rows } = await db.query<any>('SELECT locale FROM membership_plan_translations WHERE membership_plan_id = ?', [id]);
    expect(rows.map((r) => r.locale)).toEqual(['es']);
  });

  it('copies the translations on Duplicate', async () => {
    const created = await request.post('/membership-plans').set(h()).send({
      name: uniq('Weekend'), translations: { ca: { name: 'Cap de setmana', description: 'Dissabte i diumenge' } },
    });
    const dup = await request.post(`/membership-plans/${created.body.id}/duplicate`).set(h());
    expect(dup.status).toBe(201);
    expect(dup.body.translations).toEqual({ ca: { name: 'Cap de setmana', description: 'Dissabte i diumenge' } });
  });

  it('names an Assigned Plan in the request language, the base name otherwise', async () => {
    const name = uniq('Evening');
    const created = await request.post('/membership-plans').set(h()).send({
      name, translations: { es: { name: 'Tardes' } },
    });
    const planId = Number(created.body.id);
    const { insertId: memberId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [gymId, 'Translated Member', `${uniq('m')}@test.local`],
    );
    const assignmentId = await createTestDraftAssignment(gymId, Number(memberId), planId);

    const es = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'es');
    expect(es.status).toBe(200);
    expect(es.body.plan_name).toBe('Tardes');
    const en = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'en');
    expect(en.body.plan_name).toBe(name);
    const ca = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'ca');
    expect(ca.body.plan_name).toBe(name);

    const list = await request.get('/user-memberships').set(h()).set('x-locale', 'es').query({ member_id: memberId });
    expect(list.body.find((r: any) => Number(r.id) === assignmentId)?.plan_name).toBe('Tardes');

    const config = await request.get(`/user-memberships/member/${memberId}/configuration`).set(h()).set('x-locale', 'es');
    expect(config.status).toBe(200);
    expect(config.body.plans.find((p: any) => Number(p.id) === assignmentId)?.plan_name).toBe('Tardes');
  });
});
