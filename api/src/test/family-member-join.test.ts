// #4485 — a member joining a family hands their individual plans and recurring Products to the
// destination family's owner, is left with an empty Active Product Set, and the future billing of
// both is regenerated. Scenarios from the issue, not from the move module.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestFamily, createTestGym,
  createTestMembership, onDate, request,
} from './helpers';
import { insertRecurringLine } from '../api/recurring-line-writer';
import { materialiseScheduledEvents } from '../api/product-set-configuration';

afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
// Mid-month: no Monthly charge is due on the day of the join.
const MID_MONTH = '2026-12-15';
const START = '2026-10-01';

const get = (p: string, gym = gymId) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const post = (p: string, body: object) => request.post(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

async function member(name: string, card = true): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, image_thumbnail_url) VALUES (?, ?, ?, ?)',
    [gymId, name, `join-${uniq()}@test.com`, `https://cdn.example.com/${uniq()}.jpg`]);
  if (card) await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
    [gymId, insertId]);
  return Number(insertId);
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 24, 0, 0)`, [gymId, `Join-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}

async function product(name: string, amount: number, sharing: 'individual' | 'shared' = 'individual'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, sharing_type)
     VALUES (?, ?, 'service', ?, 'EUR', 'month', 'active', 0, ?)`, [gymId, name, amount, sharing]);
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

async function familyIdOf(memberId: number): Promise<number> {
  const { rows } = await db.query<{ family_id: number }>('SELECT family_id FROM family_members WHERE member_id = ?', [memberId]);
  return Number(rows[0].family_id);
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

/** Rebuilds a set's unattempted future events, so they include lines inserted after activation. */
async function rematerialise(setId: number, today: string) {
  await db.query(
    `DELETE be FROM billing_events be WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'charge_created'
       AND be.billing_date > ? AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)`,
    [gymId, setId, today]);
  await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: setId, today }));
}

/**
 * A destination family (an owner paying for a plan of their own) and a joining member alone in a
 * solo family, paying for an individual plan and a recurring Product assigned to themself.
 */
async function scenario(today: string, opts: { ownerCard?: boolean } = {}) {
  const owner = await member('Owner', opts.ownerCard ?? true);
  const joiner = await member('Joiner');
  const familyId = await createTestFamily(gymId, owner);
  const soloFamilyId = await createTestFamily(gymId, joiner);
  const ownerPlan = await createTestDraftAssignment(gymId, owner, await plan(40), { startsAt: START });
  await activateTestAssignment(gymId, ownerPlan);
  const ownerSet = (await activeSetOf(owner))!;
  const joinerPlan = await createTestDraftAssignment(gymId, joiner, await plan(30), { startsAt: START });
  await activateTestAssignment(gymId, joinerPlan);
  const joinerSet = (await activeSetOf(joiner))!;
  const { rows: sch } = await db.query<{ id: number }>(
    "SELECT id FROM product_set_schedules WHERE gym_id = ? AND owner_member_id = ? AND schedule_key = 'plan'", [gymId, joiner]);
  const lineId = (await db.transaction(async (tx) => insertRecurringLine(tx, {
    gymId, productSetId: joinerSet, productId: await product(`Locker-${uniq()}`, 10), quantity: 1, startsAt: START,
    scheduleId: Number(sch[0].id), assignedMemberId: joiner,
  })))!;
  await rematerialise(joinerSet, today);
  const joinerSnapshot = (await linkedPlanSnapshots(joinerSet))[0];
  return { owner, joiner, familyId, soloFamilyId, ownerPlan, ownerSet, joinerPlan, joinerSet, joinerSnapshot, lineId };
}

beforeAll(async () => {
  gymId = await createTestGym('Family Join Gym');
  await createTestMembership(gymId);
  otherGymId = await createTestGym('Family Join Other Gym');
  await createTestMembership(otherGymId);
});

describe('Join family — the joining member\'s individual items move to the destination owner', () => {
  it('previews the transfer, refuses it unconfirmed, then moves plan and Product and regenerates both ledgers', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await scenario(MID_MONTH);
      const joinerBefore = await futureEvents(f.joiner, MID_MONTH);
      expect(joinerBefore.length).toBeGreaterThan(0);
      expect(joinerBefore[0].items).toContain('Locker');
      const { rows: snapsBefore } = await db.query<{ id: number }>(
        'SELECT id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ? ORDER BY id', [gymId, f.joinerPlan]);

      // The preview names the joining member and what the owner takes over.
      const preview = await get(`/members/${f.owner}/family/members/joining/${f.joiner}`);
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body.join).toMatchObject({
        member_id: f.joiner, name: 'Joiner', can_join: true, requires_confirmation: true, owner_member_id: f.owner,
      });
      expect(preview.body.join.image_thumbnail_url).toMatch(/^https:/);
      expect(preview.body.join.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([f.joinerPlan]);
      expect(preview.body.join.moving.products.map((l: any) => l.line_id)).toHaveLength(1);

      // Nothing moves until the transfer is confirmed.
      const unconfirmed = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner });
      expect(unconfirmed.status, JSON.stringify(unconfirmed.body)).toBe(409);
      expect(unconfirmed.body.code).toBe('join_confirmation_required');
      expect(await familyIdOf(f.joiner)).toBe(f.soloFamilyId);
      expect(await activeSetOf(f.joiner)).toBe(f.joinerSet);

      const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.family.members.map((m: any) => m.member_id).sort()).toEqual([f.owner, f.joiner].sort());
      expect(await familyIdOf(f.joiner)).toBe(f.familyId);

      // The joining member holds a new, empty Active set.
      const joinerNext = (await activeSetOf(f.joiner))!;
      expect(joinerNext).not.toBe(f.joinerSet);
      expect(res.body.moved.joining_member_product_set_id).toBe(joinerNext);
      expect(await linkedPlanSnapshots(joinerNext)).toEqual([]);
      expect(await linkedLines(joinerNext)).toEqual([]);

      // The owner's new Active set keeps their own plan and links the joiner's plan and line: no copy.
      const ownerNext = (await activeSetOf(f.owner))!;
      expect(ownerNext).not.toBe(f.ownerSet);
      expect(res.body.moved.product_set_id).toBe(ownerNext);
      const ownerLinks = await linkedPlanSnapshots(ownerNext);
      expect(ownerLinks).toContain(f.joinerSnapshot);
      expect(ownerLinks).toHaveLength(2);
      expect(await linkedLines(ownerNext)).toEqual([f.lineId]);
      const { rows: snapsAfter } = await db.query<{ id: number }>(
        'SELECT id FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ? ORDER BY id', [gymId, f.joinerPlan]);
      expect(snapsAfter).toEqual(snapsBefore);
      // Earlier versions stay where they were: the joiner's superseded set still links the plan.
      expect(await linkedPlanSnapshots(f.joinerSet)).toEqual([f.joinerSnapshot]);

      // The owner pays; the joiner is still the plan's only beneficiary and the Product's assignee.
      const { rows: snap } = await db.query<any>(
        'SELECT member_id, owner_is_beneficiary, assignment_status FROM plan_snapshots WHERE id = ?', [f.joinerSnapshot]);
      expect(Number(snap[0].member_id)).toBe(f.owner);
      expect(Number(snap[0].owner_is_beneficiary)).toBe(0);
      const { rows: asg } = await db.query<any>('SELECT assignment_status FROM plan_snapshots WHERE id = ?', [f.joinerPlan]);
      expect(asg[0].assignment_status).toBe('active');
      const { rows: ben } = await db.query<any>(
        'SELECT member_id, is_owner FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ?', [f.joinerSnapshot]);
      expect(ben.map((b: any) => [Number(b.member_id), Number(b.is_owner)])).toEqual([[f.joiner, 0]]);
      const { rows: line } = await db.query<any>(
        'SELECT member_id, assigned_member_id FROM product_periodical_snapshots WHERE id = ?', [f.lineId]);
      expect([Number(line[0].member_id), Number(line[0].assigned_member_id)]).toEqual([f.owner, f.joiner]);

      // Billing: the joiner has no future charge; the owner is billed the joiner's items on the same dates.
      expect(await futureEvents(f.joiner, MID_MONTH)).toEqual([]);
      const ownerAfter = await futureEvents(f.owner, MID_MONTH);
      const lockerDates = ownerAfter.filter((e) => e.items.includes('Locker')).map((e) => e.date);
      expect(lockerDates).toEqual(joinerBefore.map((e) => e.date));
      expect(ownerAfter.every((e) => e.memberId === f.owner && e.setId === ownerNext)).toBe(true);
      // No date is billed twice for the Locker.
      expect(new Set(lockerDates).size).toBe(lockerDates.length);
    });
  });

  it('a member with nothing to transfer joins without a confirmation and gets no new set', async () => {
    const owner = await member('Plain Owner');
    const joiner = await member('Plain Joiner');
    const familyId = await createTestFamily(gymId, owner);
    await createTestFamily(gymId, joiner);
    const preview = await get(`/members/${owner}/family/members/joining/${joiner}`);
    expect(preview.body.join).toMatchObject({ can_join: true, requires_confirmation: false });
    const res = await post(`/members/${owner}/family/members`, { member_id: joiner });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.moved).toBeNull();
    expect(await familyIdOf(joiner)).toBe(familyId);
    expect(await activeSetOf(joiner)).toBeNull();
  });

  it('is refused while the joining member holds a plan shared with somebody else, and nothing changes', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await scenario(MID_MONTH);
      const partner = await member('Partner');
      await db.query(
        `INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner)
         SELECT gym_id, id, ?, 0 FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?`, [partner, gymId, f.joinerPlan]);
      const preview = await get(`/members/${f.owner}/family/members/joining/${f.joiner}`);
      expect(preview.body.join.can_join).toBe(false);
      expect(preview.body.join.blocking.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([f.joinerPlan]);

      const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('join_blocked');
      expect(res.body.blocking.plans).toHaveLength(1);
      expect(await familyIdOf(f.joiner)).toBe(f.soloFamilyId);
      expect(await activeSetOf(f.joiner)).toBe(f.joinerSet);
      expect(await activeSetOf(f.owner)).toBe(f.ownerSet);
    });
  });

  it('is refused while the joining member holds a Family (shared) recurring Product', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await scenario(MID_MONTH);
      const { rows: sch } = await db.query<{ id: number }>(
        "SELECT id FROM product_set_schedules WHERE gym_id = ? AND owner_member_id = ? AND schedule_key = 'plan'", [gymId, f.joiner]);
      await db.transaction(async (tx) => insertRecurringLine(tx, {
        gymId, productSetId: f.joinerSet, productId: await product(`Family-Pass-${uniq()}`, 20, 'shared'), quantity: 1,
        startsAt: START, scheduleId: Number(sch[0].id), assignedMemberId: null,
      }));
      const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('join_blocked');
      expect(res.body.blocking.products).toHaveLength(1);
      expect(await familyIdOf(f.joiner)).toBe(f.soloFamilyId);
    });
  });

  // #4642: the destination owner's stored card is never asked for; only the joining member's own
  // source-family eligibility decides the join.
  it('#4642: joins and hands the charges over when the destination owner has no stored card', async () => {
    await onDate(MID_MONTH, async () => {
      const f = await scenario(MID_MONTH, { ownerCard: false });
      const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(await familyIdOf(f.joiner)).toBe(f.familyId);
      // The owner now pays for the joining member's future charges, still without a card…
      expect((await futureEvents(f.owner, MID_MONTH)).some((e) => e.items.includes('Locker'))).toBe(true);
      expect(await futureEvents(f.joiner, MID_MONTH)).toEqual([]);
      // …and no stored card was created, moved or removed by the join.
      const { rows: cards } = await db.query<{ member_id: number }>(
        'SELECT member_id FROM payment_methods WHERE gym_id = ? AND member_id IN (?, ?)', [gymId, f.owner, f.joiner]);
      expect(cards.map((c) => Number(c.member_id))).toEqual([f.joiner]);
    });
  });

  /** A joining member alone in a solo family, with one charge of their own active set. */
  async function joinerWithCharge(charge: { eventType: 'charge_created' | 'failed_billing'; date: string }) {
    const owner = await member('Pay Owner', false);
    const joiner = await member('Pay Joiner');
    const familyId = await createTestFamily(gymId, owner);
    const soloFamilyId = await createTestFamily(gymId, joiner);
    const set = await db.query(
      "INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', '2020-01-01')", [gymId, joiner]);
    const event = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date)
       VALUES (?, ?, ?, 'system', 25, ?, ?)`, [gymId, joiner, charge.eventType, set.insertId, charge.date]);
    return { owner, joiner, familyId, soloFamilyId, eventId: Number(event.insertId) };
  }

  it('#4642: is refused while the joining member has a past charge that remains unpaid, whatever the cards', async () => {
    const f = await joinerWithCharge({ eventType: 'failed_billing', date: '2020-02-01' });
    const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe('unsettled_payments');
    expect(res.body.member_ids).toEqual([f.joiner]);
    expect(await familyIdOf(f.joiner)).toBe(f.soloFamilyId);
  });

  it('#4642: is refused while a payment of the joining member is in flight', async () => {
    const f = await joinerWithCharge({ eventType: 'charge_created', date: '2999-01-01' });
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, source, provider, provider_order, attempt)
       VALUES (?, ?, 25, 'EUR', ?, 'pending', 'billing_run', 'monei', ?, 1)`, [gymId, f.joiner, f.eventId, `ord-join-${uniq()}`]);
    const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner, confirm_transfer: true });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe('payment_in_flight');
    expect(await familyIdOf(f.joiner)).toBe(f.soloFamilyId);
  });

  it('#4642: a joining member whose own charges are only scheduled for the future is not blocked by them', async () => {
    const f = await joinerWithCharge({ eventType: 'charge_created', date: '2999-01-01' });
    const res = await post(`/members/${f.owner}/family/members`, { member_id: f.joiner });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await familyIdOf(f.joiner)).toBe(f.familyId);
  });

  it('#4642: is refused while the joining member owns a family with other members', async () => {
    const owner = await member('Dest Owner', false);
    const joiner = await member('Other Family Owner');
    const kid = await member('Other Family Kid');
    const familyId = await createTestFamily(gymId, owner);
    const otherFamilyId = await createTestFamily(gymId, joiner, [kid]);
    const res = await post(`/members/${owner}/family/members`, { member_id: joiner });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe('already_in_family');
    expect(await familyIdOf(joiner)).toBe(otherFamilyId);
    expect(familyId).not.toBe(otherFamilyId);
  });

  it('the preview is tenant-scoped and needs authentication', async () => {
    const owner = await member('Scoped Owner');
    const joiner = await member('Scoped Joiner');
    await createTestFamily(gymId, owner);
    await createTestFamily(gymId, joiner);
    const other = await get(`/members/${owner}/family/members/joining/${joiner}`, otherGymId);
    expect(other.status).toBe(404);
    const anon = await request.get(`/members/${owner}/family/members/joining/${joiner}`).set('x-gym-id', gymId);
    expect(anon.status).toBe(401);
  });
});
