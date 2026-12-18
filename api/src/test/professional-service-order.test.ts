// #4303: staff order the gym's Professional Services by dragging them
// (#3990's Products order, one table over); the order is persisted
// (`professional_services.position`, written by `PUT /professional-services/order`),
// is the Admin list's order, and is the order the Members App and the Admin's
// Members → Professional Services tab list them.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let otherServiceId: number;
let memberId: number;
let memberUserId: string;
const ids: Record<string, number> = {};

const asAdmin = (req: any, gym = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const putOrder = (order: unknown, gym = gymId) =>
  asAdmin(request.put('/professional-services/order'), gym).send({ order });
const ours = (names: string[]) => names.filter((n) => n in ids || n === 'Copy of Massage');
const listNames = async (query = '') =>
  ours((await asAdmin(request.get(`/professional-services${query}`))).body.map((s: { name: string }) => s.name));

async function createService(name: string, gym = gymId): Promise<number> {
  const res = await asAdmin(request.post('/professional-services'), gym).send({ name });
  expect(res.status).toBe(201);
  return res.body.id;
}

beforeAll(async () => {
  gymId = await createTestGym('PS Order Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('PS Order Other Gym');
  await createTestMembership(otherGymId, 'admin');
  for (const name of ['Yoga', 'Pilates', 'Boxing', 'Massage']) ids[name] = await createService(name);
  // Massage is inactive: hidden from members' lists and from a status filter, but it keeps its slot.
  expect((await asAdmin(request.post(`/professional-services/${ids.Massage}/deactivate`))).status).toBe(200);
  otherServiceId = await createService('Other Gym Service', otherGymId);

  memberUserId = `ps-order-member-${Date.now()}`;
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Order Member', `${memberUserId}@test.com`, memberUserId]);
  memberId = insertId;
  await createTestMembership(gymId, 'member', memberUserId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Professional Service display order', () => {
  it('appends a new service after the gym\'s last one and lists in that order', async () => {
    expect(await listNames()).toEqual(['Yoga', 'Pilates', 'Boxing', 'Massage']);
  });

  it('persists a new order and lists the services in it', async () => {
    const order = [ids.Boxing, ids.Massage, ids.Yoga, ids.Pilates];
    const res = await putOrder(order);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: number }) => r.id)).toEqual(order);
    expect(await listNames()).toEqual(['Boxing', 'Massage', 'Yoga', 'Pilates']);
  });

  it('reorders a filtered view inside its own slots, never moving a hidden service', async () => {
    expect(await listNames('?status=active')).toEqual(['Boxing', 'Yoga', 'Pilates']);
    expect((await putOrder([ids.Pilates, ids.Boxing, ids.Yoga])).status).toBe(200);
    expect(await listNames()).toEqual(['Pilates', 'Massage', 'Boxing', 'Yoga']);
  });

  it('lists the Members App\'s services in the configured order', async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUserId } as any);
    const res = await request.get('/me/professional-services').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(ours(res.body.items.map((s: { name: string }) => s.name))).toEqual(['Pilates', 'Boxing', 'Yoga']);
  });

  it('lists Members → Professional Services in the configured order', async () => {
    const res = await asAdmin(request.get(`/members/${memberId}/professional-services/wallet`));
    expect(res.status).toBe(200);
    expect(ours(res.body.map((s: { name: string }) => s.name))).toEqual(['Pilates', 'Boxing', 'Yoga']);
  });

  // #4607: a duplicate sits immediately below its source, and every service
  // after the source keeps its relative place.
  it('places a duplicate immediately below its source', async () => {
    expect(await listNames()).toEqual(['Pilates', 'Massage', 'Boxing', 'Yoga']);
    const res = await asAdmin(request.post(`/professional-services/${ids.Massage}/duplicate`));
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Copy of Massage');
    expect(await listNames()).toEqual(['Pilates', 'Massage', 'Copy of Massage', 'Boxing', 'Yoga']);
    await db.query('UPDATE professional_services SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [res.body.id]);
    expect(await listNames()).toEqual(['Pilates', 'Massage', 'Boxing', 'Yoga']);
  });

  it('refuses an unknown, repeated or another gym\'s id and moves nothing', async () => {
    expect((await putOrder([ids.Yoga, ids.Yoga])).status).toBe(400);
    expect((await putOrder([ids.Yoga, 999999999])).status).toBe(400);
    expect((await putOrder([ids.Yoga, otherServiceId])).status).toBe(400);
    expect((await putOrder([])).status).toBe(400);
    expect((await putOrder('nope')).status).toBe(400);
    expect(await listNames()).toEqual(['Pilates', 'Massage', 'Boxing', 'Yoga']);
  });

  it('requires authentication and the admin role', async () => {
    const unauth = await request.put('/professional-services/order').set('x-gym-id', gymId).send({ order: [ids.Yoga] });
    expect(unauth.status).toBe(401);
    const userId = `ps-order-frontdesk-${Date.now()}`;
    await createTestMembership(gymId, 'front_desk', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.put('/professional-services/order').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ order: [ids.Yoga, ids.Boxing] });
    expect(res.status).toBe(403);
  });
});
