// #3693 — a Membership Plan's benefit sections report each Product's own
// Sharing Type (`products.sharing_type`: `individual` | `shared`, read
// *Family*), so the Plans card can show it between Quantity and Frequency.
// It is the Product's configuration, never the plan's beneficiaries, and it is
// reported for a stored row and for an implicit mandatory one alike.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createPlan(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`,
    [gymId, `ST-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`],
  );
  return insertId;
}

async function createProduct(
  gymId: string, type: string, billingFrequency: string, sharingType: 'individual' | 'shared',
  mandatory = false,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, is_system, currency, sharing_type, mandatory)
     VALUES (?, ?, ?, ?, 'active', 0, 'EUR', ?, ?)`,
    [gymId, `P-${type}-${sharingType}-${Math.random().toString(36).slice(2, 7)}`,
      type, billingFrequency, sharingType, mandatory ? 1 : 0],
  );
  return insertId;
}

const SECTIONS = [
  { path: 'session-benefits', embedded: 'session_benefits', type: 'sessions', frequency: 'once' },
  { path: 'oneoff-benefits', embedded: 'oneoff_benefits', type: 'merchandise', frequency: 'once' },
  { path: 'periodical-benefits', embedded: 'periodical_benefits', type: 'service', frequency: 'month' },
] as const;

describe('Sharing Type on Membership Plan benefit sections (#3693)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Sharing Type Plan Gym');
    await createTestMembership(gymId, 'admin');
  });

  for (const section of SECTIONS) {
    it(`${section.path}: reports Individual and Family Products as configured`, async () => {
      const planId = await createPlan(gymId);
      const individualId = await createProduct(gymId, section.type, section.frequency, 'individual');
      const familyId = await createProduct(gymId, section.type, section.frequency, 'shared');

      const put = await request
        .put(`/membership-plans/${planId}/${section.path}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ items: [{ product_id: individualId, quantity: 2 }, { product_id: familyId, quantity: 1 }] });
      expect(put.status).toBe(200);

      const res = await request
        .get(`/membership-plans/${planId}/${section.path}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(200);
      expect(res.body.find((r: any) => r.product_id === individualId).product_sharing_type).toBe('individual');
      expect(res.body.find((r: any) => r.product_id === familyId).product_sharing_type).toBe('shared');
      // Quantity is untouched by the new field.
      expect(res.body.find((r: any) => r.product_id === individualId).quantity).toBe(2);

      const plan = await request
        .get(`/membership-plans/${planId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(plan.status).toBe(200);
      const embedded = plan.body[section.embedded] as any[];
      expect(embedded.find((r) => r.product_id === individualId).product_sharing_type).toBe('individual');
      expect(embedded.find((r) => r.product_id === familyId).product_sharing_type).toBe('shared');
    });
  }

  it('reports the Sharing Type of an implicit mandatory row the Plan has not stored', async () => {
    const planId = await createPlan(gymId);
    const mandatoryId = await createProduct(gymId, 'service', 'month', 'shared', true);
    try {
      const res = await request
        .get(`/membership-plans/${planId}/periodical-benefits`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(200);
      const row = res.body.find((r: any) => r.product_id === mandatoryId);
      expect(row).toMatchObject({ implicit: true, product_sharing_type: 'shared' });
    } finally {
      // Keep the gym's other plans free of this mandatory item.
      await db.query(`UPDATE products SET mandatory = 0 WHERE id = ?`, [mandatoryId]);
    }
  });
});
