// #3990: staff order the gym's Products by dragging them in the Products
// section (#3989's Plans order, one table over); the order is persisted
// (`products.position`, written by `PUT /products/order`), is the Products
// list's default order and is the order the Members App lists the Products a
// member may buy.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let otherProductId: number;
const ids: Record<string, number> = {};

const asAdmin = (req: any, gym = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const putOrder = (order: unknown, gym = gymId) =>
  asAdmin(request.put('/products/order'), gym).send({ order });
/** The gym's own (non-System) Products, as the list returns them. */
const listNames = async (query = '') =>
  (await asAdmin(request.get(`/products${query}`))).body
    .filter((p: { name: string }) => p.name in ids || p.name === 'Copy of Locker')
    .map((p: { name: string }) => p.name);

async function createProduct(name: string, gym = gymId): Promise<number> {
  const res = await asAdmin(request.post('/products'), gym).send({
    name, type: 'fee', amount: 10, billing_frequency: 'once', status: 'active', enrollment_status: 'public',
  });
  expect(res.status).toBe(201);
  return res.body.id;
}

beforeAll(async () => {
  gymId = await createTestGym('Product Order Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Product Order Other Gym');
  await createTestMembership(otherGymId, 'admin');
  for (const name of ['Locker', 'Towel', 'Shaker', 'Bottle']) ids[name] = await createProduct(name);
  // Bottle is inactive: hidden from members, but it still holds its slot.
  await db.query("UPDATE products SET status = 'inactive' WHERE id = ?", [ids.Bottle]);
  otherProductId = await createProduct('Other Gym Product', otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Product display order', () => {
  it('appends a new Product after the gym\'s last one and lists in that order by default', async () => {
    expect(await listNames()).toEqual(['Locker', 'Towel', 'Shaker', 'Bottle']);
  });

  it('persists a new order and lists the Products in it', async () => {
    const order = [ids.Shaker, ids.Locker, ids.Towel, ids.Bottle];
    // Every live Product of the gym (its seeded System ones included) may be named.
    const res = await putOrder(order);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: number }) => r.id).filter((id: number) => order.includes(id))).toEqual(order);
    expect(await listNames()).toEqual(['Shaker', 'Locker', 'Towel', 'Bottle']);
  });

  it('reorders a filtered view inside its own slots, never moving a hidden Product', async () => {
    expect(await listNames('?status=active')).toEqual(['Shaker', 'Locker', 'Towel']);
    expect((await putOrder([ids.Towel, ids.Shaker, ids.Locker])).status).toBe(200);
    expect(await listNames()).toEqual(['Towel', 'Shaker', 'Locker', 'Bottle']);
  });

  it('still sorts by a clicked column header', async () => {
    expect(await listNames('?sort=name&order=asc')).toEqual(['Bottle', 'Locker', 'Shaker', 'Towel']);
  });

  it('places a duplicate at the end', async () => {
    const res = await asAdmin(request.post(`/products/${ids.Locker}/duplicate`));
    expect(res.status).toBe(201);
    expect((await listNames()).at(-1)).toBe('Copy of Locker');
    await db.query('UPDATE products SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [res.body.id]);
  });

  it('lists the Members App\'s Products in the configured order', async () => {
    const userId = `product-order-member-${Date.now()}`;
    await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
      [gymId, 'Order Member', `${userId}@test.com`, userId]);
    await createTestMembership(gymId, 'member', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.get('/me/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const names = res.body.items.map((p: { name: string }) => p.name).filter((n: string) => n in ids);
    expect(names).toEqual(['Towel', 'Shaker', 'Locker']);
  });

  it('refuses an unknown, repeated or another gym\'s id and moves nothing', async () => {
    expect((await putOrder([ids.Towel, ids.Towel])).status).toBe(400);
    expect((await putOrder([ids.Towel, 999999999])).status).toBe(400);
    expect((await putOrder([ids.Towel, otherProductId])).status).toBe(400);
    expect((await putOrder([])).status).toBe(400);
    expect((await putOrder('nope')).status).toBe(400);
    expect(await listNames()).toEqual(['Towel', 'Shaker', 'Locker', 'Bottle']);
  });

  it('requires authentication and the admin role', async () => {
    const unauth = await request.put('/products/order').set('x-gym-id', gymId).send({ order: [ids.Towel] });
    expect(unauth.status).toBe(401);
    const userId = `product-order-trainer-${Date.now()}`;
    await createTestMembership(gymId, 'trainer_performance', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.put('/products/order').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ order: [ids.Towel, ids.Shaker] });
    expect(res.status).toBe(403);
  });
});
