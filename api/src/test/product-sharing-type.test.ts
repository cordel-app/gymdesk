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

async function createProfessionalService(gymId: string, name: string, sharingType: 'individual' | 'family' = 'family'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, sharing_type) VALUES (?, ?, 0, NULL, ?)`,
    [gymId, name, sharingType],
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

  it('refuses Individual on an edit of a legacy unlinked Product', async () => {
    const created = await post({ name: 'PT Pack E', type: 'sessions', units: 5, professional_service_ids: [psId] });
    await db.query('DELETE FROM product_professional_services WHERE product_id = ?', [created.body.id]);
    const back = await put(created.body.id, { sharing_type: 'individual' });
    expect(back.status).toBe(400);
    expect(back.body.code).toBe('sharing_type_follows_service');
    const { rows } = await db.query<{ sharing_type: string }>('SELECT sharing_type FROM products WHERE id = ?', [created.body.id]);
    expect(rows[0].sharing_type).toBe('shared');
  });

  it('an unrelated edit puts a legacy Individual sessions Product right', async () => {
    const created = await post({ name: 'PT Pack F', type: 'sessions', units: 5, professional_service_ids: [psId] });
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
    const created = await post({ name: 'PT Pack T', type: 'sessions', units: 5, professional_service_ids: [psId] });
    const otherGym = await createTestGym('Sharing Type Other Gym');
    await createTestMembership(otherGym, 'admin');
    const res = await request.put(`/products/${created.body.id}`).set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGym).send({ description: 'x' });
    expect(res.status).toBe(404);
  });
});

// #4557: a sessions Product's Sharing type is read from the Professional
// Service it is linked to (never set on the Product), and the Product cannot be
// saved without one; One per Member, which #3689 refuses a link, is the exception.
describe('A sessions Product reads its Sharing type from its Professional Service (#4557)', () => {
  let gymId: string;
  let familyPs: number;
  let individualPs: number;
  const post = (body: object) =>
    request.post('/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const put = (id: number, body: object) =>
    request.put(`/products/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const get = (id: number) =>
    request.get(`/products/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  beforeAll(async () => {
    gymId = await createTestGym('Service Sharing Gym');
    await createTestMembership(gymId, 'admin');
    familyPs = await createProfessionalService(gymId, 'Family Swim', 'family');
    individualPs = await createProfessionalService(gymId, 'Personal Training', 'individual');
  });

  it("reads the linked service's Sharing Type, and follows a change of selection", async () => {
    const created = await post({ name: 'Swim Pack', type: 'sessions', units: 5, professional_service_ids: [familyPs] });
    expect(created.status).toBe(201);
    expect(created.body.service_sharing_type).toBe('family');

    const switched = await put(created.body.id, { professional_service_ids: [individualPs] });
    expect(switched.status).toBe(200);
    expect(switched.body.service_sharing_type).toBe('individual');
    expect((await get(created.body.id)).body.service_sharing_type).toBe('individual');
    // The column stays what #4493 stage 3 stores, so no wallet reader moves.
    expect(switched.body.sharing_type).toBe('shared');
  });

  it("follows a change to the service's own Sharing Type", async () => {
    const ps = await createProfessionalService(gymId, 'Climbing Coaching', 'family');
    const created = await post({ name: 'Climb Pack', type: 'sessions', units: 5, professional_service_ids: [ps] });
    await db.query("UPDATE professional_services SET sharing_type = 'individual' WHERE id = ?", [ps]);
    expect((await get(created.body.id)).body.service_sharing_type).toBe('individual');
  });

  it('reads mixed for a legacy Product linked to services that disagree', async () => {
    const created = await post({ name: 'Legacy Mixed Pack', type: 'sessions', units: 5, professional_service_ids: [familyPs] });
    await db.query(
      'INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, created.body.id, individualPs],
    );
    expect((await get(created.body.id)).body.service_sharing_type).toBe('mixed');
  });

  it('cannot be set on the Product: Individual is refused, Family changes nothing', async () => {
    const created = await post({ name: 'Set Pack', type: 'sessions', units: 5, professional_service_ids: [familyPs] });
    const individual = await put(created.body.id, { sharing_type: 'individual' });
    expect(individual.status).toBe(400);
    expect(individual.body.code).toBe('sharing_type_follows_service');
    const family = await post({ name: 'Set Pack 2', type: 'sessions', units: 5, professional_service_ids: [individualPs], sharing_type: 'shared' });
    expect(family.status).toBe(201);
    expect(family.body.service_sharing_type).toBe('individual');
  });

  it('refuses a save that removes the last Professional Service and keeps the link', async () => {
    const created = await post({ name: 'Keep Link Pack', type: 'sessions', units: 5, professional_service_ids: [familyPs] });
    const res = await put(created.body.id, { professional_service_ids: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('professional_service_required');
    const after = await get(created.body.id);
    expect(after.body.professional_services.map((s: { id: number }) => s.id)).toEqual([familyPs]);
  });

  it('leaves a legacy unlinked Product editable by a request that does not touch its services', async () => {
    const created = await post({ name: 'Legacy Unlinked Pack', type: 'sessions', units: 5, professional_service_ids: [familyPs] });
    await db.query('DELETE FROM product_professional_services WHERE product_id = ?', [created.body.id]);
    const res = await put(created.body.id, { description: 'Five sessions' });
    expect(res.status).toBe(200);
    expect(res.body.service_sharing_type).toBeNull();
  });

  it('saves a One per Member sessions Product without a service (#3689 refuses it one)', async () => {
    const res = await post({ name: 'Single Pack', type: 'sessions', units: 1, one_per_member: true });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('individual');
  });

  it('leaves other types unchanged: no service needed and no derived Sharing type', async () => {
    const res = await post({ name: 'Towel', type: 'merchandise', sharing_type: 'shared' });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('shared');
    expect(res.body.service_sharing_type).toBeNull();
  });
});
