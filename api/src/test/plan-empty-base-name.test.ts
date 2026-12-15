// #4362 stage 3 — a Membership Plan may be created and saved with its Name only in the staff
// member's language (the owner's Option A on #4397): English stays empty, no language's text is
// copied into another, and a gym may hold several plans with no English name. A plan named in
// no language at all is still refused.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': 'es' });

async function stored(id: number) {
  const { rows: [plan] } = await db.query<any>('SELECT name, description FROM membership_plans WHERE id = ?', [id]);
  const { rows: tr } = await db.query<any>(
    'SELECT locale, name, description FROM membership_plan_translations WHERE membership_plan_id = ? ORDER BY locale', [id]);
  return { plan, tr: Object.fromEntries(tr.map((t: any) => [t.locale, { name: t.name, description: t.description }])) };
}

async function createSpanish(name: string) {
  return request.post('/membership-plans').set(h()).send({
    name: '', description: null,
    translations: { es: { name, description: `${name} descripción` }, ca: { name: '', description: null } },
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Empty Base Name Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /membership-plans', () => {
  it('stores a Name given only in Spanish as Spanish, with English empty', async () => {
    const name = uniq('Ilimitado');
    const res = await createSpanish(name);
    expect(res.status).toBe(201);
    const { plan, tr } = await stored(res.body.id);
    expect(plan.name).toBe('');
    expect(plan.description).toBeNull();
    expect(tr.es).toEqual({ name, description: `${name} descripción` });
    expect(tr.ca).toBeUndefined();
  });

  it('lets one gym hold several plans with no English name', async () => {
    const a = await createSpanish(uniq('Mañanas'));
    const b = await createSpanish(uniq('Tardes'));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
  });

  it('still refuses two plans with the same English name', async () => {
    const name = uniq('Unlimited');
    expect((await request.post('/membership-plans').set(h()).send({ name })).status).toBe(201);
    expect((await request.post('/membership-plans').set(h()).send({ name })).status).toBe(409);
  });

  it('refuses a plan named in no language', async () => {
    const res = await request.post('/membership-plans').set(h()).send({
      name: '  ', translations: { es: { name: '', description: 'solo descripción' } },
    });
    expect(res.status).toBe(400);
  });
});

describe('PUT /membership-plans/:id', () => {
  it('edits the Spanish Name and leaves English and Catalan as they were', async () => {
    const created = await request.post('/membership-plans').set(h()).send({
      name: uniq('Gold'), translations: { ca: { name: uniq('Or'), description: null } },
    });
    expect(created.status).toBe(201);
    const before = await stored(created.body.id);
    const esName = uniq('Oro');
    const res = await request.put(`/membership-plans/${created.body.id}`).set(h()).send({
      name: before.plan.name,
      translations: { es: { name: esName, description: null }, ca: before.tr.ca },
    });
    expect(res.status).toBe(200);
    const after = await stored(created.body.id);
    expect(after.plan.name).toBe(before.plan.name);
    expect(after.tr.ca).toEqual(before.tr.ca);
    expect(after.tr.es.name).toBe(esName);
  });

  it('accepts an emptied English Name while Spanish still names the plan', async () => {
    const created = await request.post('/membership-plans').set(h()).send({
      name: uniq('Silver'), translations: { es: { name: uniq('Plata'), description: null } },
    });
    const res = await request.put(`/membership-plans/${created.body.id}`).set(h()).send({ name: '' });
    expect(res.status).toBe(200);
    expect((await stored(created.body.id)).plan.name).toBe('');
  });

  it('refuses a save that leaves the plan named in no language, changing nothing', async () => {
    const name = uniq('Bronze');
    const created = await request.post('/membership-plans').set(h()).send({ name });
    const res = await request.put(`/membership-plans/${created.body.id}`).set(h()).send({ name: '' });
    expect(res.status).toBe(400);
    expect((await stored(created.body.id)).plan.name).toBe(name);
  });
});

describe('POST /membership-plans/:id/duplicate', () => {
  it('keeps the copy without an English name and marks its other names as the copy', async () => {
    const name = uniq('Familiar');
    const created = await createSpanish(name);
    const res = await request.post(`/membership-plans/${created.body.id}/duplicate`).set(h());
    expect(res.status).toBe(201);
    const copy = await stored(res.body.id);
    expect(copy.plan.name).toBe('');
    expect(copy.tr.es.name).toBe(`${name} (Copy)`);
    // The original is left as it was.
    expect((await stored(created.body.id)).tr.es.name).toBe(name);
  });
});
