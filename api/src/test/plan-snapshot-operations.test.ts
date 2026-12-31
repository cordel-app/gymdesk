import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { addCoverage, createDraft } from '../api/product-sets';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';
import { editPlanSnapshotToProductSet, linkPlanSnapshotToProductSet } from '../api/plan-snapshot-add';
import { cloneConfiguration } from '../api/product-set-bridge';

// #4403 — the three Membership Plan snapshot operations of a Product Set are explicit: Add always
// creates an independent snapshot (first plan or not) and never re-freezes another plan; Edit copies a
// named snapshot into the destination set keeping its anchor and lineage; Link reuses one unchanged.

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'T', type: 'staff' };

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'M', `ops-${uniq()}@example.com`]);
  return Number(insertId);
}

/** A monthly plan with a fee scope, a member limit, Billing & Duration and one included Product of each kind. */
async function plan(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
                                   free_periods, paid_periods, membership_fee_scope)
     VALUES (?, ?, 'active', 'public', '2', 1, 6, 'per_member')`, [gymId, `Ops-${uniq()}`]);
  const planId = Number(insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const product = async (frequency: string, amount: number) => {
    const { insertId: id } = await db.query(
      `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
       VALUES (?, ?, 'other', ?, 'active', 'public', 'EUR', ?, 'inclusive')`, [gymId, `P-${uniq()}`, frequency, amount]);
    return Number(id);
  };
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, \`action\`)
                  VALUES (?, ?, ?, 1, 'waive')`, [gymId, planId, await product('once', 25)]);
  await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity)
                  VALUES (?, ?, ?, 2)`, [gymId, planId, await product('month', 10)]);
  return planId;
}

const CONFIG_COLUMNS = `membership_plan_id, member_id, status, starts_at, ends_at, membership_fee_price, free_periods,
  paid_periods, bonus_periods, pay_beforehand_periods, auto_renew, ends_after_cycle, recurring_billing_interval,
  recurring_billing_unit, membership_fee_scope, member_limit, owner_is_beneficiary, plan_name`;

/** What a snapshot says: its configuration, its lines and its beneficiaries — never its id. */
async function describeSnapshot(id: number) {
  const { rows: [snap] } = await db.query<any>(`SELECT ${CONFIG_COLUMNS} FROM plan_snapshots WHERE id = ?`, [id]);
  const lines: Record<string, unknown[]> = {};
  for (const t of ['plan_session_snapshots', 'plan_oneoff_snapshots', 'plan_periodical_snapshots']) {
    const { rows } = await db.query<any>(
      `SELECT product_id, quantity, item_name, item_billing_frequency, unit_price, \`action\`, \`value\`, mandatory,
              direct_adjustment_action, direct_adjustment_value
         FROM ${t} WHERE plan_snapshot_id = ? ORDER BY product_id`, [id]);
    lines[t] = rows;
  }
  const { rows: beneficiaries } = await db.query<any>(
    'SELECT member_id, is_owner FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ? ORDER BY member_id', [id]);
  return { snap: { ...snap, starts_at: String(snap.starts_at) }, lines, beneficiaries };
}

const linksOf = async (setId: number) => {
  const { rows } = await db.query<{ plan_snapshot_id: number }>(
    'SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0 ORDER BY id',
    [setId]);
  return rows.map((r) => Number(r.plan_snapshot_id));
};

async function draftWithPlan(owner: number, planId: number) {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(d.kind);
    const snapshotId = await addPlanSnapshotToProductSet(tx, {
      gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 40, startsAt: TODAY,
    });
    return { setId: d.productSet.id, snapshotId };
  });
}

beforeAll(async () => { gymId = await createTestGym('Plan snapshot operations gym'); });
afterAll(async () => { await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]); await cleanupTestGyms(); await db.end(); });

describe('Add', () => {
  it('writes the same information for a first plan and for a plan added to a set that already holds one', async () => {
    const planId = await plan();
    const first = await draftWithPlan(await member(), planId);

    const other = await draftWithPlan(await member(), await plan());
    const added = await db.transaction((tx) => addPlanSnapshotToProductSet(tx, {
      gymId, productSetId: other.setId, membershipPlanId: planId, membershipFeePrice: 40, startsAt: TODAY,
    }));

    const a = await describeSnapshot(first.snapshotId);
    const b = await describeSnapshot(added);
    // Each is its own owner's; everything else the plan froze is identical.
    expect({ ...b.snap, member_id: null }).toEqual({ ...a.snap, member_id: null });
    expect(b.lines).toEqual(a.lines);
    expect(b.lines.plan_oneoff_snapshots).toHaveLength(1);
    expect(b.lines.plan_periodical_snapshots).toHaveLength(1);
    expect(b.beneficiaries).toEqual([{ member_id: b.snap.member_id, is_owner: 1 }]);
  });

  it('adding the same plan twice creates two independent snapshots and never re-freezes the first', async () => {
    const planId = await plan();
    const { setId, snapshotId } = await draftWithPlan(await member(), planId);
    const before = await describeSnapshot(snapshotId);

    const second = await db.transaction((tx) => addPlanSnapshotToProductSet(tx, {
      gymId, productSetId: setId, membershipPlanId: planId, membershipFeePrice: 55, startsAt: TODAY,
    }));

    expect(second).not.toBe(snapshotId);
    expect(await linksOf(setId)).toEqual([snapshotId, second]);
    expect(await describeSnapshot(snapshotId)).toEqual(before);
    expect(Number((await describeSnapshot(second)).snap.membership_fee_price)).toBe(55);
  });
});

describe('Edit', () => {
  it('copies the named snapshot into the destination set with its anchor and lineage, leaving the source alone', async () => {
    const owner = await member();
    const planId = await plan();
    const { setId: activeSet, snapshotId: source } = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      const id = await addPlanSnapshotToProductSet(tx, {
        gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 40, startsAt: TODAY,
      });
      await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId: owner, isOwner: true });
      const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
      return { setId: d.productSet.id, snapshotId: id };
    });
    const before = await describeSnapshot(source);

    const { draftId, copy } = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      const id = await editPlanSnapshotToProductSet(tx, gymId, source, d.productSet.id);
      return { draftId: d.productSet.id, copy: id };
    });

    expect(copy).not.toBe(source);
    expect(await linksOf(draftId)).toEqual([copy]);
    expect(await linksOf(activeSet)).toEqual([source]);
    const { rows: [lineage] } = await db.query<any>(
      `SELECT c.copied_from_plan_snapshot_id AS copied_from, c.anchor_plan_snapshot_id AS copy_anchor,
              s.anchor_plan_snapshot_id AS source_anchor
         FROM plan_snapshots c JOIN plan_snapshots s ON s.id = ? WHERE c.id = ?`, [source, copy]);
    expect(Number(lineage.copied_from)).toBe(source);
    expect(lineage.copy_anchor).toEqual(lineage.source_anchor);
    const edited = await describeSnapshot(copy);
    expect(edited.lines).toEqual(before.lines);
    expect(edited.beneficiaries).toEqual(before.beneficiaries);
    expect({ ...edited.snap, status: null }).toEqual({ ...before.snap, status: null });
    expect(await describeSnapshot(source)).toEqual(before);
  });
});

describe('Link', () => {
  it('reuses the snapshot unchanged: no copy, nothing written on it', async () => {
    const owner = await member();
    const planId = await plan();
    const { setId, snapshotId } = await draftWithPlan(owner, planId);
    const before = await describeSnapshot(snapshotId);
    const { rows: [{ n: countBefore }] } = await db.query<any>('SELECT COUNT(*) AS n FROM plan_snapshots WHERE gym_id = ?', [gymId]);

    const other = await member();
    const target = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: other, membershipPlanId: null, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await linkPlanSnapshotToProductSet(tx, gymId, snapshotId, d.productSet.id);
      await linkPlanSnapshotToProductSet(tx, gymId, snapshotId, d.productSet.id); // idempotent
      return d.productSet.id;
    });

    expect(await linksOf(target)).toEqual([snapshotId]);
    expect(await linksOf(setId)).toEqual([snapshotId]);
    const { rows: [{ n: countAfter }] } = await db.query<any>('SELECT COUNT(*) AS n FROM plan_snapshots WHERE gym_id = ?', [gymId]);
    expect(Number(countAfter)).toBe(Number(countBefore));
    expect(await describeSnapshot(snapshotId)).toEqual(before);
  });

  it('a new version links every unchanged plan of its predecessor, in order, without duplicating one', async () => {
    const owner = await member();
    const planId = await plan();
    const { setId, snapshotId } = await draftWithPlan(owner, planId);
    const second = await db.transaction((tx) => addPlanSnapshotToProductSet(tx, {
      gymId, productSetId: setId, membershipPlanId: planId, membershipFeePrice: 20, startsAt: TODAY,
    }));
    const before = [await describeSnapshot(snapshotId), await describeSnapshot(second)];

    const successor = await db.transaction(async (tx) => {
      await addCoverage(tx, { gymId, productSetId: setId, memberId: owner, isOwner: true, planSnapshotId: snapshotId });
      const out = await activateWithEvents(tx, { gymId, productSetId: setId, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await cloneConfiguration(tx, gymId, setId, d.productSet.id);
      return d.productSet.id;
    });
    const { rows: [{ n }] } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM plan_snapshots WHERE id IN (?, ?) OR copied_from_plan_snapshot_id IN (?, ?)',
      [snapshotId, second, snapshotId, second]);
    expect(Number(n)).toBe(2);
    expect(await linksOf(successor)).toEqual([snapshotId, second]);
    const after = [await describeSnapshot(snapshotId), await describeSnapshot(second)];
    const noStatus = (d: Awaited<ReturnType<typeof describeSnapshot>>) => ({ ...d, snap: { ...d.snap, status: null } });
    expect(after.map(noStatus)).toEqual(before.map(noStatus));
  });
});
