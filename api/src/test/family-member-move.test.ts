// #4483 stage 2 — Remove member moves the departing member's individual plans and recurring
// Products to an Active Product Set of their own, and regenerates the future billing on both sides.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestFamily, createTestGym,
  createTestMembership, onDate, request,
} from './helpers';
import { insertRecurringLine } from '../api/recurring-line-writer';
import { activateWithEvents, materialiseScheduledEvents } from '../api/product-set-configuration';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
// Mid-month: no Monthly charge is due on the day of the removal.
const MID_MONTH = '2026-12-15';
const START = '2026-10-01';

const del = (p: string) => request.delete(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const get = (p: string) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function member(name: string, card = true): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `mv-${uniq()}@test.com`]);
  if (card) await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
    [gymId, insertId]);
  return Number(insertId);
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 24, 0, 0)`, [gymId, `Move-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}

async function product(name: string, amount: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, sharing_type)
     VALUES (?, ?, 'service', ?, 'EUR', 'month', 'active', 0, 'individual')`, [gymId, name, amount]);
  return Number(insertId);
}

async function activeSetOf(memberId: number): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, memberId]);
  return rows[0] ? Number(rows[0].id) : null;
}

async function linkedPlanSnapshots(setId: number): Promise<number[]> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT plan_snapshot_id AS id FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0 ORDER BY id', [setId]);
  return rows.map((r) => Number(r.id));
}

async function linkedLines(setId: number): Promise<number[]> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT product_periodical_snapshot_id AS id FROM product_set_periodical_snapshots WHERE product_set_id = ? ORDER BY id', [setId]);
  return rows.map((r) => Number(r.id));
}

/** Future scheduled events of a member's sets: date, payer, and the line names they bill. */
async function futureEvents(memberId: number, after: string) {
  const { rows } = await db.query<any>(
    `SELECT be.id, be.billing_date, be.member_id, be.product_set_id,
            GROUP_CONCAT(bl.item_name ORDER BY bl.item_name SEPARATOR '|') AS items
       FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
       LEFT JOIN billing_event_lines bl ON bl.billing_event_id = be.id
      WHERE be.gym_id = ? AND ps.owner_member_id = ? AND be.event_type = 'charge_created' AND be.billing_date > ?
      GROUP BY be.id ORDER BY be.billing_date, be.id`, [gymId, memberId, after]);
  return rows.map((r: any) => ({
    date: (r.billing_date instanceof Date ? r.billing_date.toISOString() : String(r.billing_date)).slice(0, 10),
    memberId: Number(r.member_id), setId: Number(r.product_set_id), items: String(r.items ?? ''),
  }));
}

/**
 * An owner paying, in one Active set, for a plan that covers the leaver alone, a recurring Product
 * assigned to the leaver and one assigned to themself, with the future events materialised.
 */
async function family(today: string, opts: { leaverCard?: boolean } = {}) {
  const owner = await member('Owner');
  const leaver = await member('Leaver', opts.leaverCard ?? true);
  const familyId = await createTestFamily(gymId, owner, [leaver]);
  const planId = await plan(30);
  const um = await createTestDraftAssignment(gymId, owner, planId, { startsAt: START });
  await activateTestAssignment(gymId, um);
  const setId = (await activeSetOf(owner))!;
  // The plan covers the leaver only; the owner pays for it.
  await db.query('UPDATE plan_snapshots SET owner_is_beneficiary = 0 WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [gymId, um]);
  await db.query(
    `DELETE b FROM plan_snapshot_beneficiaries b JOIN plan_snapshots s ON s.id = b.plan_snapshot_id
      WHERE s.gym_id = ? AND s.anchor_plan_snapshot_id = ?`, [gymId, um]);
  await db.query(
    `INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner)
     SELECT gym_id, id, ?, 0 FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?`, [leaver, gymId, um]);
  const { rows: sch } = await db.query<{ id: number }>(
    "SELECT id FROM product_set_schedules WHERE gym_id = ? AND owner_member_id = ? AND schedule_key = 'plan'", [gymId, owner]);
  const scheduleId = Number(sch[0].id);
  const { leaverLine, ownerLine } = await db.transaction(async (tx) => ({
    leaverLine: (await insertRecurringLine(tx, {
      gymId, productSetId: setId, productId: await product(`Locker-${uniq()}`, 10), quantity: 1, startsAt: START,
      scheduleId, assignedMemberId: leaver,
    }))!,
    ownerLine: (await insertRecurringLine(tx, {
      gymId, productSetId: setId, productId: await product(`Towel-${uniq()}`, 5), quantity: 1, startsAt: START,
      scheduleId, assignedMemberId: owner,
    }))!,
  }));
  // The window again, now with the lines (the unattempted future events are regenerated).
  await db.query(
    `DELETE be FROM billing_events be WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'charge_created'
       AND be.billing_date > ? AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)`,
    [gymId, setId, today]);
  await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: setId, today }));
  const { rows: snaps } = await db.query<{ id: number }>(
    'SELECT id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [gymId, um]);
  return { owner, leaver, familyId, um, setId, scheduleId, leaverLine, ownerLine, snapshotIds: snaps.map((r) => Number(r.id)) };
}

beforeAll(async () => {
  gymId = await createTestGym('Family Move Gym');
  await createTestMembership(gymId);
});

describe('Remove member — individual items move to the departing member', () => {
  it('moves the plan and the recurring Product to an Active set of their own and regenerates both sides\' billing', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await family(MID_MONTH);
      const before = await futureEvents(f.owner, MID_MONTH);
      expect(before.length).toBeGreaterThan(0);
      expect(before[0].items).toContain('Locker');
      const planSnapshot = (await linkedPlanSnapshots(f.setId))[0];

      const preview = await get(`/members/${f.owner}/family/members/${f.leaver}/removal`);
      expect(preview.body.removal.can_remove).toBe(true);
      expect(preview.body.removal.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([f.um]);

      const res = await del(`/members/${f.owner}/family/members/${f.leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.family.members.map((m: any) => m.member_id)).toEqual([f.owner]);

      // The leaver's own Active set links the same plan snapshot and the same line row: nothing copied.
      const mySet = (await activeSetOf(f.leaver))!;
      expect(res.body.moved.product_set_id).toBe(mySet);
      expect(await linkedPlanSnapshots(mySet)).toEqual([planSnapshot]);
      expect(await linkedLines(mySet)).toEqual([f.leaverLine]);
      const { rows: snaps } = await db.query<{ id: number }>(
        'SELECT id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [gymId, f.um]);
      expect(snaps.map((r) => Number(r.id))).toEqual(f.snapshotIds);
      const { rows: snap } = await db.query<any>('SELECT member_id, status FROM plan_snapshots WHERE id = ?', [planSnapshot]);
      expect(Number(snap[0].member_id)).toBe(f.leaver);
      expect(snap[0].status).toBe('active');
      // The earlier version keeps its link: the owner's superseded set still names the plan.
      expect(await linkedPlanSnapshots(f.setId)).toEqual([planSnapshot]);
      const { rows: old } = await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [f.setId]);
      expect(old[0].status).toBe('superseded');

      // The owner's new Active version keeps their own line only.
      const ownerSet = (await activeSetOf(f.owner))!;
      expect(ownerSet).not.toBe(f.setId);
      expect(await linkedPlanSnapshots(ownerSet)).toEqual([]);
      expect(await linkedLines(ownerSet)).toEqual([f.ownerLine]);

      // The assignment runs on, now the leaver's.
      const { rows: asg } = await db.query<any>('SELECT assignment_status FROM plan_snapshots WHERE id = ?', [f.um]);
      expect(asg[0].assignment_status).toBe('active');

      // Billing: the owner is billed for the towel only; the leaver for the plan and the locker, on the
      // same dates, on a schedule of their own; no date is billed twice.
      const ownerAfter = await futureEvents(f.owner, MID_MONTH);
      expect(ownerAfter.length).toBeGreaterThan(0);
      for (const e of ownerAfter) {
        expect(e.setId).toBe(ownerSet);
        expect(e.items).not.toContain('Locker');
        expect(e.items).toContain('Towel');
      }
      const leaverAfter = await futureEvents(f.leaver, MID_MONTH);
      expect(leaverAfter.map((e) => e.date)).toEqual(before.map((e) => e.date));
      for (const e of leaverAfter) {
        expect(e.memberId).toBe(f.leaver);
        expect(e.setId).toBe(mySet);
        expect(e.items).toContain('Locker');
        expect(e.items).not.toContain('Towel');
      }
      const { rows: sch } = await db.query<any>(
        "SELECT owner_member_id, anchor_date FROM product_set_schedules WHERE id = (SELECT schedule_id FROM plan_snapshots WHERE id = ?)",
        [planSnapshot]);
      expect(Number(sch[0].owner_member_id)).toBe(f.leaver);
    });
  });

  it('a plan beside the owner\'s own one moves into the set the leaver already holds', async () => {
    await onDate(MID_MONTH, async () => {
      const owner = await member('Owner 3');
      const leaver = await member('Leaver 3');
      await createTestFamily(gymId, owner, [leaver]);
      // The leaver already pays for a plan of their own.
      const leaverPlan = await createTestDraftAssignment(gymId, leaver, await plan(15), { startsAt: START });
      await activateTestAssignment(gymId, leaverPlan);
      const leaverSet = (await activeSetOf(leaver))!;
      // The owner's set: their own plan first, then one for the leaver, added through the Assign editor.
      const ownPlan = await createTestDraftAssignment(gymId, owner, await plan(40), { startsAt: START });
      await activateTestAssignment(gymId, ownPlan);
      const draft = await request.post('/product-sets/draft').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
        .send({ member_id: owner });
      expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
      const kidPlanId = await plan(25);
      const assigned = await request.post(`/membership-plans/${kidPlanId}/assign`)
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
        .send({ owner_member_id: owner, beneficiary_member_ids: [leaver], starts_at: '2027-01-01', promotion_ids: [] });
      expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
      const { rows: carts } = await db.query<{ id: number }>(
        "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'", [gymId, owner]);
      // Committed as a paid checkout's webhook commits it (its first charge is next month's).
      const act = await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: Number(carts[0].id), today: MID_MONTH }));
      expect(act.kind).toBe('ok');
      const ownerSet = (await activeSetOf(owner))!;
      const [ownSnapshot, kidSnapshot] = await linkedPlanSnapshots(ownerSet);
      expect(kidSnapshot).toBeDefined();
      const leaverOwnSnapshot = (await linkedPlanSnapshots(leaverSet))[0];

      const ownerBefore = await futureEvents(owner, MID_MONTH);
      expect(ownerBefore.length).toBeGreaterThan(0);
      const res = await del(`/members/${owner}/family/members/${leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);

      // The owner's new version keeps their own plan, as the same running assignment.
      const ownerNext = (await activeSetOf(owner))!;
      expect(ownerNext).not.toBe(ownerSet);
      expect(await linkedPlanSnapshots(ownerNext)).toEqual([ownSnapshot]);
      const { rows: own } = await db.query<any>('SELECT assignment_status FROM plan_snapshots WHERE id = ?', [ownPlan]);
      expect(own[0].assignment_status).toBe('active');

      // The leaver's new version is their own set plus the moved plan, their own plan first.
      const leaverNext = (await activeSetOf(leaver))!;
      expect(leaverNext).not.toBe(leaverSet);
      expect(await linkedPlanSnapshots(leaverNext)).toEqual([leaverOwnSnapshot, kidSnapshot]);
      const { rows: prev } = await db.query<any>('SELECT previous_product_set_id FROM product_sets WHERE id = ?', [leaverNext]);
      expect(Number(prev[0].previous_product_set_id)).toBe(leaverSet);

      // The moved plan's future charges are the leaver's now, on the same dates, and the owner's ledger
      // holds no future charge for it any more.
      const ownerAfter = await futureEvents(owner, MID_MONTH);
      const leaverAfter = await futureEvents(leaver, MID_MONTH);
      expect(ownerAfter.filter((e) => ownerBefore.some((b) => b.date === e.date && b.items === e.items))).toEqual([]);
      expect(leaverAfter.map((e) => [e.date, e.items])).toEqual(ownerBefore.map((e) => [e.date, e.items]));
      expect(leaverAfter.every((e) => e.memberId === leaver && e.setId === leaverNext)).toBe(true);
    });
  });

  it('#4560: moves the items to a member with no stored card, and initiates no payment', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await family(MID_MONTH, { leaverCard: false });
      const res = await del(`/members/${f.owner}/family/members/${f.leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const leaverSet = await activeSetOf(f.leaver);
      expect(leaverSet).not.toBeNull();
      // The leaver's recurring Product is theirs to pay now, on future dates only.
      const leaverAfter = await futureEvents(f.leaver, MID_MONTH);
      expect(leaverAfter.length).toBeGreaterThan(0);
      expect(leaverAfter.every((e) => e.items.includes('Locker'))).toBe(true);
      expect((await futureEvents(f.owner, MID_MONTH)).some((e) => e.items.includes('Locker'))).toBe(false);
      expect(leaverAfter.every((e) => e.memberId === f.leaver && e.setId === leaverSet)).toBe(true);
      const { rows: attempts } = await db.query<any>(
        `SELECT COUNT(*) AS n FROM payment_requests pr JOIN billing_events be ON be.id = pr.billing_event_id
          WHERE pr.gym_id = ? AND be.member_id = ?`, [gymId, f.leaver]);
      expect(Number(attempts[0].n)).toBe(0);
    });
  });

  it('is refused while a later period of a moving item is already paid in the owner\'s ledger', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await family(MID_MONTH);
      await db.query(
        `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, schedule_id,
                                     period_start, period_end, billing_date, status)
         VALUES (?, ?, 'payment_recorded', 'system', 45, ?, ?, '2027-03-01', '2027-03-31', '2027-03-01', 'paid')`,
        [gymId, f.owner, f.setId, f.scheduleId]);
      const res = await del(`/members/${f.owner}/family/members/${f.leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('removal_billing_due');
      expect(res.body.billing_dates).toEqual(['2027-03-01']);
      expect(await activeSetOf(f.leaver)).toBeNull();
    });
  });

  it('is refused on a day a charge for a moving item is due, and nothing changes', async () => {
    const day = '2027-01-01';
    await onDate(day, async () => {
      const f = await family(day);
      // The charge due today stays the owner's; it is in the ledger.
      await db.query(
        `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, schedule_id,
                                     period_start, period_end, billing_date, status)
         VALUES (?, ?, 'charge_created', 'system', 45, ?, ?, ?, '2027-01-31', ?, 'scheduled')`,
        [gymId, f.owner, f.setId, f.scheduleId, day, day]).catch(() => undefined);
      const res = await del(`/members/${f.owner}/family/members/${f.leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('removal_billing_due');
      expect(res.body.billing_dates).toContain(day);
      expect(await activeSetOf(f.owner)).toBe(f.setId);
      expect(await activeSetOf(f.leaver)).toBeNull();
      const { rows } = await db.query<any>('SELECT family_id FROM family_members WHERE member_id = ?', [f.leaver]);
      expect(Number(rows[0].family_id)).toBe(f.familyId);
    });
  });
});

describe('Remove member — who pays the moved items (#4645 stage 4)', () => {
  it('records the leaver, not the family they left, as the payer of the charges regenerated for them', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await family(MID_MONTH);
      // #4904: how they are collected is the leaver's Default Payment Method, not the owner's.
      await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [f.leaver]);
      const res = await del(`/members/${f.owner}/family/members/${f.leaver}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const mySet = (await activeSetOf(f.leaver))!;
      const { rows } = await db.query<{ payer_member_id: number | null; payment_method: string | null }>(
        `SELECT payer_member_id, payment_method FROM billing_events
          WHERE gym_id = ? AND product_set_id = ? AND event_type = 'charge_created' AND billing_date > ?`,
        [gymId, mySet, MID_MONTH]);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => Number(r.payer_member_id))).toEqual(rows.map(() => f.leaver));
      expect(rows.map((r) => r.payment_method)).toEqual(rows.map(() => 'cash'));
    });
  });
});
