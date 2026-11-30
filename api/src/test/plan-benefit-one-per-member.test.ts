// #3629 stage 1 — a Membership Plan line whose Product is One per Member holds
// one unit per member: the Plan's quantity for it is 1, normalised by the API on
// every benefit section and reported as such, while other Products keep the
// quantity staff configure.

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
    [gymId, `OPM-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`],
  );
  return insertId;
}

async function createProduct(
  gymId: string, type: string, billingFrequency: string, onePerMember: boolean,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, is_system, currency, one_per_member)
     VALUES (?, ?, ?, ?, 'active', 0, 'EUR', ?)`,
    [gymId, `P-${type}-${onePerMember ? 'opm' : 'n'}-${Math.random().toString(36).slice(2, 7)}`,
      type, billingFrequency, onePerMember ? 1 : 0],
  );
  return insertId;
}

const SECTIONS = [
  { path: 'session-benefits', table: 'membership_plan_session', type: 'sessions', frequency: 'once' },
  { path: 'oneoff-benefits', table: 'membership_plan_oneoff', type: 'merchandise', frequency: 'once' },
  { path: 'periodical-benefits', table: 'membership_plan_periodical', type: 'service', frequency: 'month' },
] as const;

describe('One per Member quantity on Membership Plan benefit sections', () => {
  let gymId: string;
  let gymB: string;

  beforeAll(async () => {
    gymId = await createTestGym('OPM Plan Gym');
    gymB = await createTestGym('OPM Plan Gym B');
    await createTestMembership(gymId, 'admin');
    await createTestMembership(gymB, 'admin');
  });

  for (const section of SECTIONS) {
    describe(section.path, () => {
      let planId: number;
      let onePerMemberId: number;
      let ordinaryId: number;

      beforeAll(async () => {
        planId = await createPlan(gymId);
        onePerMemberId = await createProduct(gymId, section.type, section.frequency, true);
        ordinaryId = await createProduct(gymId, section.type, section.frequency, false);
      });

      it('normalises a submitted quantity to 1 for a One per Member Product and keeps the others', async () => {
        const res = await request
          .put(`/membership-plans/${planId}/${section.path}`)
          .set('Authorization', TEST_AUTH_HEADER)
          .set('x-gym-id', gymId)
          .send({
            items: [
              { product_id: onePerMemberId, quantity: 4, mandatory: false },
              { product_id: ordinaryId, quantity: 3 },
            ],
          });
        expect(res.status).toBe(200);
        const opm = res.body.find((r: any) => r.product_id === onePerMemberId);
        const ord = res.body.find((r: any) => r.product_id === ordinaryId);
        expect(opm).toMatchObject({ quantity: 1, product_one_per_member: true, mandatory: false });
        expect(ord).toMatchObject({ quantity: 3, product_one_per_member: false });

        const { rows } = await db.query<any>(
          `SELECT product_id, quantity FROM ${section.table} WHERE membership_plan_id = ? ORDER BY product_id`,
          [planId],
        );
        expect(rows.map((r) => [r.product_id, r.quantity])).toEqual(
          [[onePerMemberId, 1], [ordinaryId, 3]].sort((a, b) => a[0] - b[0]),
        );
      });

      it('reads a row stored before the rule as one per member, on the section and the plan', async () => {
        await db.query(`UPDATE ${section.table} SET quantity = 5 WHERE membership_plan_id = ? AND product_id = ?`,
          [planId, onePerMemberId]);
        const sectionRes = await request
          .get(`/membership-plans/${planId}/${section.path}`)
          .set('Authorization', TEST_AUTH_HEADER)
          .set('x-gym-id', gymId);
        expect(sectionRes.status).toBe(200);
        expect(sectionRes.body.find((r: any) => r.product_id === onePerMemberId).quantity).toBe(1);

        const planRes = await request
          .get(`/membership-plans/${planId}`)
          .set('Authorization', TEST_AUTH_HEADER)
          .set('x-gym-id', gymId);
        expect(planRes.status).toBe(200);
        const embedded = JSON.stringify(planRes.body);
        expect(embedded).toContain('"product_one_per_member":true');
      });

      it('duplicates the line as one per member', async () => {
        const dup = await request
          .post(`/membership-plans/${planId}/duplicate`)
          .set('Authorization', TEST_AUTH_HEADER)
          .set('x-gym-id', gymId);
        expect(dup.status).toBe(201);
        const { rows } = await db.query<any>(
          `SELECT product_id, quantity FROM ${section.table} WHERE membership_plan_id = ?`, [dup.body.id],
        );
        expect(rows.find((r) => r.product_id === onePerMemberId).quantity).toBe(1);
        expect(rows.find((r) => r.product_id === ordinaryId).quantity).toBe(3);
      });

      it('is not reachable from another gym', async () => {
        const res = await request
          .put(`/membership-plans/${planId}/${section.path}`)
          .set('Authorization', TEST_AUTH_HEADER)
          .set('x-gym-id', gymB)
          .send({ items: [{ product_id: onePerMemberId, quantity: 2 }] });
        expect(res.status).toBe(404);
      });
    });
  }
});
