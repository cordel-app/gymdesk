/**
 * #4086: a gym may exist with zero Centers. Creating and duplicating a gym no
 * longer creates one, so the flows that default a center must handle "none"
 * explicitly: a write that needs a Center is a 400 that says to create one, and
 * nothing creates a Center for it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { NO_ACTIVE_CENTER_MESSAGE } from '../infra/centerContext';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
const H = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

beforeAll(async () => {
  gymId = await createTestGym('Centerless Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function centerCount(): Promise<number> {
  const { rows } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM centers WHERE gym_id = ?', [gymId]);
  return Number(rows[0].n);
}

describe('a gym with zero Centers', () => {
  it('lists no Centers', async () => {
    const res = await request.get('/centers').set(H());
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('refuses a Space with no center_id, saying to create a Center, and creates none', async () => {
    const res = await request.post('/spaces').set(H()).send({ name: 'Studio', capacity: 10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(NO_ACTIVE_CENTER_MESSAGE);
    expect(await centerCount()).toBe(0);
  });

  it('creates a physical Member with no center assignment', async () => {
    const res = await request.post('/members').set(H()).send({
      name: 'No Center Member', email: `no-center-${Date.now()}@example.com`,
    });
    expect(res.status).toBe(201);
    const { rows } = await db.query('SELECT center_id FROM member_centers WHERE member_id = ?', [res.body.id]);
    expect(rows).toHaveLength(0);
    const centers = await request.get(`/members/${res.body.id}/centers`).set(H());
    expect(centers.status).toBe(200);
    expect(centers.body).toEqual([]);
    expect(await centerCount()).toBe(0);
  });

  it('defaults to the Center once an Admin creates one', async () => {
    const created = await request.post('/centers').set(H()).send({ name: 'First Center' });
    expect(created.status).toBe(201);
    const res = await request.post('/spaces').set(H()).send({ name: 'Studio', capacity: 10 });
    expect(res.status).toBe(201);
    expect(res.body.center_id).toBe(created.body.id);
  });
});
