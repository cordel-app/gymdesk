// #3743: Online product and Mandatory online are persisted, decided with
// Mandatory by one rule, read back, and copied by Duplicate.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Product online flags (#3743)', () => {
  let gymId: string;
  const post = (body: object) =>
    request.post('/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const put = (id: number, body: object) =>
    request.put(`/products/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const stored = async (id: number) =>
    (await db.query<any>('SELECT mandatory, online_product, mandatory_online FROM products WHERE id = ?', [id])).rows[0];

  beforeAll(async () => {
    gymId = await createTestGym('Product Online Flags Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('a new Product is not online unless asked, and reads the flags back', async () => {
    const plain = await post({ name: 'Locker', type: 'service' });
    expect(plain.status).toBe(201);
    expect(await stored(plain.body.id)).toEqual({ mandatory: 0, online_product: 0, mandatory_online: 0 });

    const online = await post({ name: 'Online coaching', type: 'service', online_product: true, mandatory_online: true });
    expect(online.status).toBe(201);
    expect(await stored(online.body.id)).toEqual({ mandatory: 0, online_product: 1, mandatory_online: 1 });
    const read = await request.get(`/products/${online.body.id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(read.status).toBe(200);
    expect(Boolean(read.body.online_product)).toBe(true);
    expect(Boolean(read.body.mandatory_online)).toBe(true);
  });

  it('refuses the combinations the form never offers, writing nothing', async () => {
    const notOnline = await post({ name: 'Bad 1', type: 'service', mandatory_online: true });
    expect(notOnline.status).toBe(400);
    expect(notOnline.body.code).toBe('mandatory_online_requires_online_product');
    const both = await post({ name: 'Bad 2', type: 'service', online_product: true, mandatory: true, mandatory_online: true });
    expect(both.status).toBe(400);
    const onlineMandatory = await post({ name: 'Bad 3', type: 'service', online_product: true, mandatory: true });
    expect(onlineMandatory.status).toBe(400);
    expect(onlineMandatory.body.code).toBe('online_product_not_mandatory');
    const notBool = await post({ name: 'Bad 4', type: 'service', online_product: 'yes' });
    expect(notBool.status).toBe(400);
    const { rows } = await db.query<any>("SELECT id FROM products WHERE gym_id = ? AND name LIKE 'Bad %'", [gymId]);
    expect(rows).toHaveLength(0);
  });

  it('enabling Online product clears Mandatory; turning it off clears Mandatory online', async () => {
    const created = await post({ name: 'Insurance', type: 'service', mandatory: true });
    const on = await put(created.body.id, { online_product: true });
    expect(on.status).toBe(200);
    expect(await stored(created.body.id)).toEqual({ mandatory: 0, online_product: 1, mandatory_online: 0 });

    expect((await put(created.body.id, { mandatory_online: true })).status).toBe(200);
    expect(await stored(created.body.id)).toEqual({ mandatory: 0, online_product: 1, mandatory_online: 1 });

    // An unrelated edit keeps the flags.
    expect((await put(created.body.id, { notes: 'edited' })).status).toBe(200);
    expect(await stored(created.body.id)).toEqual({ mandatory: 0, online_product: 1, mandatory_online: 1 });

    expect((await put(created.body.id, { mandatory: true })).status).toBe(400);
    expect((await put(created.body.id, { online_product: false })).status).toBe(200);
    expect(await stored(created.body.id)).toEqual({ mandatory: 0, online_product: 0, mandatory_online: 0 });
  });

  it('Duplicate copies the flags as they stand', async () => {
    const created = await post({ name: 'Online plan add-on', type: 'service', online_product: true, mandatory_online: true });
    const dup = await request.post(`/products/${created.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(dup.status).toBe(201);
    expect(await stored(dup.body.id)).toEqual({ mandatory: 0, online_product: 1, mandatory_online: 1 });
  });

  it('is tenant-scoped: another gym cannot change the flags', async () => {
    const created = await post({ name: 'Scoped', type: 'service' });
    const otherGym = await createTestGym('Product Online Flags Other Gym');
    await createTestMembership(otherGym, 'admin');
    const res = await request.put(`/products/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGym).send({ online_product: true });
    expect(res.status).toBe(404);
    expect(await stored(created.body.id)).toEqual({ mandatory: 0, online_product: 0, mandatory_online: 0 });
  });
});
