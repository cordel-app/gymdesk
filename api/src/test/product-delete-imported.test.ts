// #3992 — an imported Product can be soft-deleted from the Products list, its
// dependencies are reported first, and importing its template again creates a
// new, independent copy instead of restoring the deleted one.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const auth = (gymId: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

async function templateId(name: string): Promise<number> {
  const { rows } = await db.query<any>('SELECT id FROM base_products WHERE name = ? AND deleted_at IS NULL', [name]);
  return Number(rows[0].id);
}

async function importTemplate(gymId: string, baseId: number) {
  return request.post('/products/import').set(auth(gymId)).send({ base_product_ids: [baseId] });
}

async function liveCopyOf(gymId: string, baseId: number): Promise<number | null> {
  const { rows } = await db.query<any>(
    'SELECT id FROM products WHERE gym_id = ? AND base_product_id = ? AND deleted_at IS NULL',
    [gymId, baseId],
  );
  return rows.length ? Number(rows[0].id) : null;
}

describe('Deleting an imported Product (#3992)', () => {
  let gymId: string;
  let otherGym: string;
  let readOnlyGym: string;
  let lockerTemplate: number;
  let packageTemplate: number;

  beforeAll(async () => {
    gymId = await createTestGym('Delete Imported Gym');
    await createTestMembership(gymId, 'admin');
    otherGym = await createTestGym('Delete Imported Other Gym');
    await createTestMembership(otherGym, 'admin');
    readOnlyGym = await createTestGym('Delete Imported Accountant Gym');
    await createTestMembership(readOnlyGym, 'accountant');
    lockerTemplate = await templateId('Locker Rental'); // has a charge type
    packageTemplate = await templateId('Personal Training Class Package (10 Sessions)'); // has none
  });

  it('reports an imported Product as deletable and a legacy System Product as not', async () => {
    expect((await importTemplate(gymId, lockerTemplate)).body.imported).toEqual([lockerTemplate]);
    const id = await liveCopyOf(gymId, lockerTemplate);
    const res = await request.get(`/products/${id}`).set(auth(gymId));
    expect(res.status).toBe(200);
    expect(res.body.is_system).toBe(1);
    expect(res.body.deletable).toBe(true);

    const { insertId } = await db.query(
      `INSERT INTO products (gym_id, name, type, is_system, created_at) VALUES (?, 'Legacy System Item', 'fee', 1, UTC_TIMESTAMP())`,
      [gymId],
    );
    const legacy = await request.get(`/products/${insertId}`).set(auth(gymId));
    expect(legacy.body.deletable).toBe(false);
    expect((await request.delete(`/products/${insertId}`).set(auth(gymId))).status).toBe(403);
  });

  it('reports the live Plans and Promotions that configure it, never another gym\'s', async () => {
    const productId = (await liveCopyOf(gymId, lockerTemplate))!;
    const { insertId: planId } = await db.query(
      "INSERT INTO membership_plans (gym_id, name) VALUES (?, 'Ref Plan')", [gymId],
    );
    await db.query(
      'INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id) VALUES (?, ?, ?)',
      [gymId, planId, productId],
    );
    const { insertId: deletedPlanId } = await db.query(
      "INSERT INTO membership_plans (gym_id, name, deleted_at) VALUES (?, 'Deleted Ref Plan', UTC_TIMESTAMP())", [gymId],
    );
    await db.query(
      'INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id) VALUES (?, ?, ?)',
      [gymId, deletedPlanId, productId],
    );
    const { insertId: promoId } = await db.query(
      "INSERT INTO promotions (gym_id, name, starts_at, ends_at) VALUES (?, 'Ref Promo', UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL 30 DAY)",
      [gymId],
    );
    await db.query(
      'INSERT INTO promotion_periodical (gym_id, promotion_id, product_id) VALUES (?, ?, ?)',
      [gymId, promoId, productId],
    );

    const res = await request.get(`/products/${productId}/references`).set(auth(gymId));
    expect(res.status).toBe(200);
    expect(res.body.usageCount).toBe(2);
    expect(res.body.references).toEqual([
      { kind: 'membership_plan', id: Number(planId), name: 'Ref Plan', status: 'draft' },
      { kind: 'promotion', id: Number(promoId), name: 'Ref Promo', status: 'active' },
    ]);

    expect((await request.get(`/products/${productId}/references`).set(auth(otherGym))).status).toBe(404);
  });

  it('requires auth, an admin and the Product\'s own gym to delete', async () => {
    const productId = (await liveCopyOf(gymId, lockerTemplate))!;
    expect((await request.delete(`/products/${productId}`).set('x-gym-id', gymId)).status).toBe(401);
    expect((await request.delete(`/products/${productId}`).set(auth(readOnlyGym))).status).toBe(403);
    expect((await request.delete(`/products/${productId}`).set(auth(otherGym))).status).toBe(404);
  });

  it('soft-deletes it, keeps what configures it and hides it from the list', async () => {
    const productId = (await liveCopyOf(gymId, lockerTemplate))!;
    const res = await request.delete(`/products/${productId}`).set(auth(gymId));
    expect(res.status).toBe(204);

    const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM products WHERE id = ?', [productId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBeTruthy();
    const { rows: config } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM membership_plan_periodical WHERE product_id = ?', [productId],
    );
    expect(Number(config[0].n)).toBe(2);

    const list = await request.get('/products').set(auth(gymId));
    expect(list.body.map((p: any) => p.id)).not.toContain(productId);

    const bin = await request.get('/recycle-bin?entity_type=product').set(auth(gymId));
    expect(bin.status).toBe(200);
    const binIds = (bin.body.items ?? bin.body).map((i: any) => Number(i.id));
    expect(binIds).toContain(productId);
  });

  it('lists the template as importable again and imports a new, independent Active copy', async () => {
    const deletedId = Number((await db.query<any>(
      'SELECT id FROM products WHERE gym_id = ? AND base_product_id = ? AND deleted_at IS NOT NULL', [gymId, lockerTemplate],
    )).rows[0].id);

    const base = await request.get('/products/base').set(auth(gymId));
    const locker = base.body.find((r: any) => r.id === lockerTemplate);
    expect(locker.imported).toBe(false);

    const res = await importTemplate(gymId, lockerTemplate);
    expect(res.body.imported).toEqual([lockerTemplate]);
    const newId = await liveCopyOf(gymId, lockerTemplate);
    expect(newId).not.toBeNull();
    expect(newId).not.toBe(deletedId);

    const { rows } = await db.query<any>('SELECT status, deleted_at FROM products WHERE id = ?', [newId]);
    expect(rows[0]).toMatchObject({ status: 'active', deleted_at: null });
    const { rows: old } = await db.query<any>('SELECT deleted_at FROM products WHERE id = ?', [deletedId]);
    expect(old[0].deleted_at).not.toBeNull();

    // A live copy still makes a repeated import a no-op.
    expect((await importTemplate(gymId, lockerTemplate)).body.skipped).toEqual([lockerTemplate]);

    // The old copy cannot be restored beside the new one; once the new one is
    // deleted, it can.
    const conflict = await request.post(`/recycle-bin/product/${deletedId}/recover`).set(auth(gymId));
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe('product_already_imported');
    expect((await request.delete(`/products/${newId}`).set(auth(gymId))).status).toBe(204);
    expect((await request.post(`/recycle-bin/product/${deletedId}/recover`).set(auth(gymId))).status).toBe(204);
    expect(await liveCopyOf(gymId, lockerTemplate)).toBe(deletedId);
  });

  it('re-imports a template with no charge type after its copy was deleted', async () => {
    expect((await importTemplate(gymId, packageTemplate)).body.imported).toEqual([packageTemplate]);
    const firstId = (await liveCopyOf(gymId, packageTemplate))!;
    expect((await request.delete(`/products/${firstId}`).set(auth(gymId))).status).toBe(204);
    expect((await importTemplate(gymId, packageTemplate)).body.imported).toEqual([packageTemplate]);
    const secondId = await liveCopyOf(gymId, packageTemplate);
    expect(secondId).not.toBeNull();
    expect(secondId).not.toBe(firstId);
  });
});
