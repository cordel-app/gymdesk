import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetOfLegacyAssignmentSql, productSetFirstCarriedAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, legacyChildQuery } from './helpers';
import { createDraft } from '../api/product-sets';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';
import { addCoverage } from '../api/product-sets';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'T', type: 'staff' };

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'M', `proj-${uniq()}@example.com`]);
  return insertId;
}
async function plan(price = 30): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `Proj-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}
async function product(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'fee', 10, 'EUR', 'month', 'active', 'available', 0)`, [gymId, `P-${uniq()}`]);
  return insertId;
}
async function commit(owner: number, planId: number | null, fee = 30) {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(d.kind);
    if (planId != null) {
      await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: fee, startsAt: TODAY });
    }
    await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId: owner, isOwner: true });
    const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
    if (out.kind !== 'ok') throw new Error(out.kind);
    return d.productSet.id;
  });
}
async function assignments(owner: number) {
  const { rows } = await db.query<any>(
    `SELECT um.id, um.status, um.membership_plan_id,
            (SELECT s.membership_fee_price FROM product_sets ps
               JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
              WHERE ${productSetOfLegacyAssignmentSql('um.id', 'ps')} ORDER BY ps.id DESC LIMIT 1) AS membership_fee_price
       FROM ${TEST_ASSIGNMENTS} um WHERE um.member_id = ? ORDER BY um.id`, [owner]);
  return rows;
}

beforeAll(async () => { gymId = await createTestGym('Projection gym'); });
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('an Active ProductSet projects its operational assignment (#1325 PR 3a)', () => {
  it('creates one assignment, never billable by the assignment pass', async () => {
    const owner = await member();
    const p = await plan(30);
    const setId = await commit(owner, p, 30);
    const rows = await assignments(owner);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ status: 'active', membership_plan_id: p });
    expect(Number(rows[0].membership_fee_price)).toBe(30);
    const { rows: link } = await db.query<any>(`SELECT ${productSetFirstCarriedAssignmentSql('product_sets')} AS user_membership_id FROM product_sets WHERE id = ?`, [setId]);
    expect(Number(link[0].user_membership_id)).toBe(Number(rows[0].id));
    const { rows: cover } = await legacyChildQuery('SELECT is_owner FROM user_membership_members WHERE user_membership_id = ?', [rows[0].id]);
    expect(cover.length).toBe(1);
  });

  it('a new version of the same plan opens a new assignment and closes the previous one (#1995 stage 2)', async () => {
    const owner = await member();
    const p = await plan(30);
    await commit(owner, p, 30);
    await commit(owner, p, 35);
    const rows = await assignments(owner);
    expect(rows.map((r: any) => r.status)).toEqual(['superseded', 'active']);
    expect(Number(rows[0].membership_fee_price)).toBe(30);
    expect(Number(rows[1].membership_fee_price)).toBe(35);
  });

  it('a different plan closes the previous assignment and opens a new one', async () => {
    const owner = await member();
    await commit(owner, await plan(30), 30);
    const second = await plan(50);
    await commit(owner, second, 50);
    const rows = await assignments(owner);
    expect(rows.map((r: any) => r.status)).toEqual(['superseded', 'active']);
    expect(Number(rows[1].membership_plan_id)).toBe(second);
  });

  it('a plan-less version has no assignment, and closes a previous one', async () => {
    const owner = await member();
    await commit(owner, await plan(30), 30);
    await commit(owner, null);
    const rows = await assignments(owner);
    // #2659 stage 2: a plan whose end date is today or later cancels at its period end.
    expect(rows.map((r: any) => r.status)).toEqual(['active_cancel_at_period_end']);

    const lockerOnly = await member();
    await commit(lockerOnly, null);
    expect((await assignments(lockerOnly)).length).toBe(0);
  });

  it('reads the frozen benefit rows through the version the assignment is linked to', async () => {
    const owner = await member();
    const prod = await product();
    const p = await plan(30);
    await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, 2)`,
      [gymId, p, prod]);
    await commit(owner, p, 30);
    const [um] = await assignments(owner);
    const { rows } = await legacyChildQuery<any>(
      'SELECT product_id, quantity FROM user_membership_periodical WHERE user_membership_id = ?', [um.id]);
    expect(rows).toEqual([expect.objectContaining({ product_id: prod, quantity: 2 })]);
  });
});
