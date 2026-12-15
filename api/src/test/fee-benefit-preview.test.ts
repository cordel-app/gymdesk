// #4435 — the live Final Price of the Membership Fee rows while their Direct Adjustment is being
// edited: `POST /user-memberships/:id/fee-benefit/preview` takes `PUT …/fee-benefit`'s body, writes
// nothing, and answers what `GET /user-memberships/:id` reports once the same body is saved.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const NEXT_FIRST = (() => {
  const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
})();
const headers = (g = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': g });

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `fee-preview-${uniq()}@example.com`]);
  return insertId;
}

/** A Draft assignment of a fee-50 monthly plan for an owner plus one more beneficiary. */
async function assignment(scope: 'per_member' | 'per_family') {
  const owner = await member('Owner');
  const other = await member('Second');
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, membership_fee_scope)
     VALUES (?, ?, 'active', 'public', 'family', ?)`, [gymId, `FeePreview-${uniq()}`, scope]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const umId = await createTestDraftAssignment(gymId, owner, planId, { startsAt: NEXT_FIRST });
  const { rows } = await db.query<any>(
    `SELECT j.plan_snapshot_id FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id
      WHERE ${productSetOfLegacyAssignmentSql('?', 'ps')} ORDER BY ps.id DESC LIMIT 1`, [umId]);
  const snapshotId = Number(rows[0].plan_snapshot_id);
  await db.query('UPDATE plan_snapshots SET membership_fee_price = 50 WHERE id = ?', [snapshotId]);
  await db.query(
    'INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 0)',
    [gymId, snapshotId, other]);
  return { umId, owner, other, snapshotId };
}

const preview = (umId: number, body: unknown, g = gymId) =>
  request.post(`/user-memberships/${umId}/fee-benefit/preview`).set(headers(g)).send(body as any);

async function storedBenefit(snapshotId: number) {
  const { rows } = await db.query<any>(
    'SELECT personal_fee_benefit_action, personal_fee_benefit_value FROM plan_snapshots WHERE id = ?', [snapshotId]);
  const { rows: ben } = await db.query<any>(
    'SELECT member_id, fee_direct_adjustment_action FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ? ORDER BY member_id',
    [snapshotId]);
  return { shared: rows[0], members: ben };
}

beforeAll(async () => {
  gymId = await createTestGym('Fee benefit preview gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Fee benefit preview other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /user-memberships/:id/fee-benefit/preview — shared benefit', () => {
  it.each([
    [{ action: 'percentage_discount', value: 20 }, 40],
    [{ action: 'fixed_discount', value: 15 }, 35],
    [{ action: 'fixed_price', value: 30 }, 30],
    [{ action: 'fixed_price', value: 80 }, 50],
    [{ action: 'waive' }, 0],
    [{ action: 'no_benefit' }, 50],
  ])('prices %j as the saved benefit would, and writes nothing', async (body, expected) => {
    const a = await assignment('per_family');
    const before = await storedBenefit(a.snapshotId);

    const res = await preview(a.umId, body);
    expect(res.status).toBe(200);
    expect(res.body.membership_fee).toBe(expected);
    expect(res.body.membership_fee_by_member).toEqual({});

    // Nothing was stored, and the card still reads the stored price.
    expect(await storedBenefit(a.snapshotId)).toEqual(before);
    const unsaved = await request.get(`/user-memberships/${a.umId}`).set(headers());
    expect(unsaved.body.membership_fee).toBe(50);

    // Saving the same body produces the same Final Price.
    const saved = await request.put(`/user-memberships/${a.umId}/fee-benefit`).set(headers()).send(body);
    expect(saved.status).toBe(200);
    const after = await request.get(`/user-memberships/${a.umId}`).set(headers());
    expect(after.body.membership_fee).toBe(res.body.membership_fee);
  });

  it('refuses an invalid value (400) as the save does', async () => {
    const a = await assignment('per_family');
    expect((await preview(a.umId, { action: 'percentage_discount', value: 120 })).status).toBe(400);
    expect((await preview(a.umId, { action: 'fixed_discount' })).status).toBe(400);
    expect((await preview(a.umId, { action: 'bogus' })).status).toBe(400);
  });
});

describe('POST /user-memberships/:id/fee-benefit/preview — per-member fee rows', () => {
  it('prices each edited row with its own adjustment, over the stored ones, and matches the save', async () => {
    const a = await assignment('per_member');
    await request.put(`/user-memberships/${a.umId}/fee-benefit`).set(headers())
      .send({ member_adjustments: [{ member_id: a.other, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 50 }] });

    const body = { member_adjustments: [{ member_id: a.owner, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 20 }] };
    const res = await preview(a.umId, body);
    expect(res.status).toBe(200);
    expect(res.body.membership_fee).toBe(50);
    expect(res.body.membership_fee_by_member).toEqual({ [String(a.owner)]: 20, [String(a.other)]: 25 });

    const unsaved = await request.get(`/user-memberships/${a.umId}`).set(headers());
    expect(unsaved.body.membership_fee_by_member).toEqual({ [String(a.other)]: 25 });

    await request.put(`/user-memberships/${a.umId}/fee-benefit`).set(headers()).send(body);
    const after = await request.get(`/user-memberships/${a.umId}`).set(headers());
    expect(after.body.membership_fee_by_member).toEqual(res.body.membership_fee_by_member);
  });

  it('refuses a member who is not a beneficiary and per-member rows on a per-family plan', async () => {
    const a = await assignment('per_member');
    const stranger = await member('Stranger');
    expect((await preview(a.umId, { member_adjustments: [{ member_id: stranger, direct_adjustment_action: 'waive' }] })).status).toBe(400);
    const f = await assignment('per_family');
    expect((await preview(f.umId, { member_adjustments: [{ member_id: f.owner, direct_adjustment_action: 'waive' }] })).status).toBe(400);
  });
});

describe('POST /user-memberships/:id/fee-benefit/preview — access', () => {
  it('401 without a session', async () => {
    const a = await assignment('per_family');
    const res = await request.post(`/user-memberships/${a.umId}/fee-benefit/preview`).set('x-gym-id', gymId)
      .send({ action: 'waive' });
    expect(res.status).toBe(401);
  });

  it("404 for another gym's assignment", async () => {
    const a = await assignment('per_family');
    expect((await preview(a.umId, { action: 'waive' }, otherGymId)).status).toBe(404);
  });

  it('403 for a profile that may not change a Direct Adjustment', async () => {
    const a = await assignment('per_family');
    await db.query('UPDATE gym_memberships SET role = ? WHERE gym_id = ? AND user_id = ?', ['front_desk', gymId, TEST_USER_ID]);
    try {
      const res = await preview(a.umId, { action: 'waive' });
      expect(res.status).toBe(403);
    } finally {
      await db.query('UPDATE gym_memberships SET role = ? WHERE gym_id = ? AND user_id = ?', ['admin', gymId, TEST_USER_ID]);
    }
  });
});
