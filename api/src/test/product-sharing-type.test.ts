// #4493 stage 3: a sessions Product has no sharing type of its own — its
// sharing follows each Professional Service's Sharing Type — so the API holds
// it at Family (stored `shared`, #2662's label) and refuses Individual, linked
// or not; One per Member (#3689) keeps Individual. Other types keep their own.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createProfessionalService(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)`,
    [gymId, name],
  );
  await db.query(
    `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, insertId],
  );
  return insertId;
}

describe('A sessions Product carries no sharing type of its own (#4493 stage 3)', () => {
  let gymId: string;
  let psId: number;
  const post = (body: object) =>
    request.post('/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const put = (id: number, body: object) =>
    request.put(`/products/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

  beforeAll(async () => {
    gymId = await createTestGym('Sharing Type Gym');
    await createTestMembership(gymId, 'admin');
    psId = await createProfessionalService(gymId, 'Personal Training');
  });

  it('creates a linked sessions Product as Family when no sharing type is sent', async () => {
    const res = await post({ name: 'PT Pack A', type: 'sessions', units: 5, professional_service_ids: [psId] });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('shared');
  });

  it('creates an unlinked sessions Product as Family too', async () => {
    const res = await post({ name: 'PT Pack U', type: 'sessions', units: 5 });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('shared');
  });

  it('refuses Individual on a sessions Product, linked or not, and writes nothing', async () => {
    for (const [name, links] of [['PT Pack B', [psId]], ['PT Pack B2', []]] as const) {
      const res = await post({ name, type: 'sessions', units: 5, professional_service_ids: links, sharing_type: 'individual' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('sharing_type_follows_service');
      const { rows } = await db.query('SELECT id FROM products WHERE gym_id = ? AND name = ?', [gymId, name]);
      expect(rows).toHaveLength(0);
    }
  });

  it('keeps another type configurable', async () => {
    const res = await post({ name: 'Locker', type: 'service' });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('individual');
    const shared = await put(res.body.id, { sharing_type: 'shared' });
    expect(shared.status).toBe(200);
    expect(shared.body.sharing_type).toBe('shared');
  });

  it('refuses Individual on an edit, even after the last link is removed', async () => {
    const created = await post({ name: 'PT Pack E', type: 'sessions', units: 5, professional_service_ids: [psId] });
    const unlinked = await put(created.body.id, { professional_service_ids: [] });
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.sharing_type).toBe('shared');
    const back = await put(created.body.id, { sharing_type: 'individual' });
    expect(back.status).toBe(400);
    expect(back.body.code).toBe('sharing_type_follows_service');
    const { rows } = await db.query<{ sharing_type: string }>('SELECT sharing_type FROM products WHERE id = ?', [created.body.id]);
    expect(rows[0].sharing_type).toBe('shared');
  });

  it('an unrelated edit puts a legacy Individual sessions Product right', async () => {
    const created = await post({ name: 'PT Pack F', type: 'sessions', units: 5 });
    await db.query("UPDATE products SET sharing_type = 'individual' WHERE id = ?", [created.body.id]);
    const res = await put(created.body.id, { description: 'Five sessions' });
    expect(res.status).toBe(200);
    expect(res.body.sharing_type).toBe('shared');
  });

  it('a One per Member sessions Product stays Individual (#3689)', async () => {
    const res = await post({ name: 'PT Pack O', type: 'sessions', units: 1, one_per_member: true });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('individual');
  });

  it("another gym's admin cannot edit the Product", async () => {
    const created = await post({ name: 'PT Pack T', type: 'sessions', units: 5 });
    const otherGym = await createTestGym('Sharing Type Other Gym');
    await createTestMembership(otherGym, 'admin');
    const res = await request.put(`/products/${created.body.id}`).set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGym).send({ description: 'x' });
    expect(res.status).toBe(404);
  });
});
