// #3689: a One per Member Product is always Individual — on create, on edit
// (an existing Product holding both is normalized on its next save), on
// Duplicate and on Import of a Base Product; a Professional Service link
// (which requires Family) is refused beside it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { importBaseProducts } from '../api/gym-default-products';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const TEMPLATE_NAME = 'One per Member Legacy Template (#3689)';
let templateId: number;

afterAll(async () => {
  if (templateId) {
    await db.query('DELETE FROM products WHERE base_product_id = ?', [templateId]);
    await db.query('DELETE FROM base_products WHERE id = ?', [templateId]);
  }
  await cleanupTestGyms();
  await db.end();
});

describe('One per Member forces Individual sharing (#3689)', () => {
  let gymId: string;
  let psId: number;
  const post = (body: object) =>
    request.post('/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const put = (id: number, body: object) =>
    request.put(`/products/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const stored = async (id: number) =>
    (await db.query<any>('SELECT sharing_type, one_per_member, notes, amount FROM products WHERE id = ?', [id])).rows[0];

  beforeAll(async () => {
    gymId = await createTestGym('One per Member Sharing Gym');
    await createTestMembership(gymId, 'admin');
    const { insertId } = await db.query(
      `INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, 'PT', 0, NULL)`, [gymId]);
    await db.query(
      `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
      [gymId, insertId]);
    psId = insertId;
  });

  it('creates a One per Member Product as Individual even when Family is asked for', async () => {
    const res = await post({ name: 'Insurance', type: 'service', one_per_member: true, sharing_type: 'shared' });
    expect(res.status).toBe(201);
    expect(res.body.sharing_type).toBe('individual');
  });

  it('enabling One per Member on a Family Product sets it Individual; disabling makes Family selectable again', async () => {
    const created = await post({ name: 'Locker', type: 'service', sharing_type: 'shared' });
    expect(created.body.sharing_type).toBe('shared');
    const on = await put(created.body.id, { one_per_member: true });
    expect(on.status).toBe(200);
    expect(on.body.sharing_type).toBe('individual');
    const familyWhileOn = await put(created.body.id, { sharing_type: 'shared' });
    expect(familyWhileOn.status).toBe(200);
    expect((await stored(created.body.id)).sharing_type).toBe('individual');
    const off = await put(created.body.id, { one_per_member: false, sharing_type: 'shared' });
    expect(off.status).toBe(200);
    expect((await stored(created.body.id)).sharing_type).toBe('shared');
  });

  it('normalizes an existing Product holding both on an unrelated edit, leaving the rest alone', async () => {
    const created = await post({ name: 'Towel', type: 'service', amount: 12 });
    await db.query("UPDATE products SET one_per_member = 1, sharing_type = 'shared' WHERE id = ?", [created.body.id]);
    const res = await put(created.body.id, { notes: 'edited', amount: 12 });
    expect(res.status).toBe(200);
    const row = await stored(created.body.id);
    expect(row).toMatchObject({ sharing_type: 'individual', one_per_member: 1, notes: 'edited' });
    expect(Number(row.amount)).toBe(12);
  });

  it('refuses One per Member on a Product linked to a Professional Service', async () => {
    const onCreate = await post({
      name: 'PT Pack', type: 'sessions', units: 5, professional_service_ids: [psId], one_per_member: true,
    });
    expect(onCreate.status).toBe(400);
    expect(onCreate.body.code).toBe('one_per_member_requires_individual');
    const linked = await post({ name: 'PT Pack 2', type: 'sessions', units: 5, professional_service_ids: [psId] });
    const onEdit = await put(linked.body.id, { one_per_member: true });
    expect(onEdit.status).toBe(400);
    expect(onEdit.body.code).toBe('one_per_member_requires_individual');
    expect(await stored(linked.body.id)).toMatchObject({ sharing_type: 'shared', one_per_member: 0 });
  });

  it('Duplicate of a legacy Product holding both copies it as Individual', async () => {
    const created = await post({ name: 'Wristband', type: 'service' });
    await db.query("UPDATE products SET one_per_member = 1, sharing_type = 'shared' WHERE id = ?", [created.body.id]);
    const dup = await request.post(`/products/${created.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    expect(await stored(dup.body.id)).toMatchObject({ sharing_type: 'individual', one_per_member: 1 });
  });

  it('Import of a legacy Base Product holding both creates an Individual Product', async () => {
    await db.query('DELETE FROM base_products WHERE name = ?', [TEMPLATE_NAME]);
    const res = await db.query(
      `INSERT INTO base_products
         (charge_type_code, name, type, amount, billing_frequency, status, enrollment_status,
          mandatory, one_time_purchase, sharing_type, one_per_member, tax_behavior, created_at, created_by)
       VALUES (NULL, ?, 'fee', 10, 'once', 'active', 'public', 0, 0, 'shared', 1, 'inclusive', UTC_TIMESTAMP(), 'test')`,
      [TEMPLATE_NAME],
    );
    templateId = res.insertId;
    const result = await importBaseProducts(gymId, [templateId], 'test');
    expect(result.imported).toEqual([templateId]);
    const { rows } = await db.query<any>(
      'SELECT sharing_type, one_per_member FROM products WHERE gym_id = ? AND base_product_id = ?', [gymId, templateId]);
    expect(rows[0]).toMatchObject({ sharing_type: 'individual', one_per_member: 1 });
  });
});
