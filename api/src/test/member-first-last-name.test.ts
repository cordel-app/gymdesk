// #4451 stage 1: POST / PUT /members write First Name, Last Name and the composed name.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const api = (gymId: string, method: 'post' | 'put', path: string) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const email = () => `name-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`;

describe('Member First Name / Last Name', () => {
  let gymId: string;
  let otherGymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Name Gym');
    otherGymId = await createTestGym('Other Name Gym');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(otherGymId, 'admin');
  });

  it('creates a member from first_name and last_name and composes name', async () => {
    const res = await api(gymId, 'post', '/members')
      .send({ first_name: ' Ana ', last_name: 'García  López', email: email() });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ first_name: 'Ana', last_name: 'García López', name: 'Ana García López' });
  });

  it('still accepts a legacy name and splits it by the first word', async () => {
    const res = await api(gymId, 'post', '/members').send({ name: 'Joan Pere Martí', email: email() });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ first_name: 'Joan', last_name: 'Pere Martí', name: 'Joan Pere Martí' });

    const single = await api(gymId, 'post', '/members').send({ name: 'Madonna', email: email() });
    expect(single.body).toMatchObject({ first_name: 'Madonna', last_name: null, name: 'Madonna' });
  });

  it('refuses a member with no first name', async () => {
    const res = await api(gymId, 'post', '/members').send({ last_name: 'García', email: email() });
    expect(res.status).toBe(400);
    const none = await api(gymId, 'post', '/members').send({ email: email() });
    expect(none.status).toBe(400);
  });

  it('updates one half and keeps the other, keeping name in step', async () => {
    const created = await api(gymId, 'post', '/members')
      .send({ first_name: 'Ana', last_name: 'García', email: email() });
    const id = created.body.id;

    const res = await api(gymId, 'put', `/members/${id}`).send({ last_name: 'López' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ first_name: 'Ana', last_name: 'López', name: 'Ana López' });

    const untouched = await api(gymId, 'put', `/members/${id}`).send({ phone: '600000000' });
    expect(untouched.body).toMatchObject({ first_name: 'Ana', last_name: 'López', name: 'Ana López' });

    const bad = await api(gymId, 'put', `/members/${id}`).send({ first_name: '' });
    expect(bad.status).toBe(400);
  });

  it('splits a row written before the fields existed on its first partial update', async () => {
    const { insertId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [gymId, 'Legacy Member Name', email()],
    );
    const res = await api(gymId, 'put', `/members/${insertId}`).send({ first_name: 'Nova' });
    expect(res.body).toMatchObject({ first_name: 'Nova', last_name: 'Member Name', name: 'Nova Member Name' });
  });

  it("answers 404 for another gym's member", async () => {
    const created = await api(gymId, 'post', '/members').send({ first_name: 'Ana', email: email() });
    const res = await api(otherGymId, 'put', `/members/${created.body.id}`).send({ last_name: 'X' });
    expect(res.status).toBe(404);
  });
});
