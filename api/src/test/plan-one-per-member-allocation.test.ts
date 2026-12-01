// #3629 stage 2 — on an assignment, a Plan line whose Product is One per Member holds one
// unit per covered member: an Individual Product is one line of quantity 1 per beneficiary
// (no recipient until a member is covered), kept in step when beneficiaries are added or
// removed, a Shared one stays a single line of 1, and the line's other agreed facts are
// untouched. Integration: the real routers against MySQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateAssignment, cleanupTestGyms, createTestGym, createTestMembership, insertTestPurchase, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);
const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

const SECTIONS = [
  { path: 'session-benefits', plan: 'membership_plan_session', snap: 'plan_session_snapshots', type: 'sessions', frequency: 'once' },
  { path: 'oneoff-benefits', plan: 'membership_plan_oneoff', snap: 'plan_oneoff_snapshots', type: 'merchandise', frequency: 'once' },
  { path: 'periodical-benefits', plan: 'membership_plan_periodical', snap: 'plan_periodical_snapshots', type: 'service', frequency: 'month' },
] as const;
type Section = (typeof SECTIONS)[number];

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `opma-${uniq()}@test.com`]);
  return Number(insertId);
}

async function product(
  section: Section, sharing: 'individual' | 'shared', onePerMember: boolean, catalogueMandatory = false,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status,
                           is_system, sharing_type, one_per_member, mandatory, created_by)
     VALUES (?, ?, ?, 20, 'EUR', ?, 'active', 'public', 0, ?, ?, ?, 'test')`,
    [gymId, `OPM ${section.type} ${uniq()}`, section.type, section.frequency, sharing, onePerMember ? 1 : 0,
      catalogueMandatory ? 1 : 0]);
  return Number(insertId);
}

/** A family plan carrying `lines` (product id, stored quantity, Plan-level Mandatory flag). */
async function plan(section: Section, lines: [number, number, number][]): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 'family')`, [gymId, `OPM plan ${uniq()}`]);
  const planId = Number(insertId);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  for (const [productId, quantity, mandatory] of lines) {
    await db.query(
      `INSERT INTO ${section.plan} (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, ?, ?)`,
      [gymId, planId, productId, quantity, mandatory]);
  }
  return planId;
}

/** An owner with a family partner and a Draft of `planId`, the partner covered unless `solo`. */
async function draft(planId: number, opts: { solo?: boolean } = {}): Promise<{ umId: number; owner: number; partner: number }> {
  const owner = await member(`Owner ${uniq()}`);
  const partner = await member(`Partner ${uniq()}`);
  await as(request.post(`/members/${owner}/family`)).send({});
  expect((await as(request.post(`/members/${owner}/family/members`)).send({ member_id: partner })).status).toBeLessThan(300);
  const res = await as(request.post('/user-memberships')).send({ member_id: owner, membership_plan_id: planId, starts_at: today() });
  expect(res.status).toBe(201);
  const umId = Number(res.body.id);
  if (!opts.solo) expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);
  return { umId, owner, partner };
}

async function sectionLines(section: Section, umId: number): Promise<any[]> {
  const res = await as(request.get(`/user-memberships/${umId}/${section.path}`));
  expect(res.status).toBe(200);
  return res.body;
}

const shape = (ls: any[], productId: number) => ls
  .filter((l) => Number(l.product_id) === productId)
  .map((l) => ({ member: l.assigned_member_id == null ? null : Number(l.assigned_member_id), quantity: Number(l.quantity) }))
  .sort((a, b) => (a.member ?? 0) - (b.member ?? 0));

/** The lines of `productId` on the owner's Active Product Set. */
async function activeLines(section: Section, owner: number, productId: number) {
  const { rows } = await db.query<any>(
    `SELECT l.assigned_member_id, l.quantity FROM ${section.snap} l
       JOIN product_set_plan_snapshots psj ON psj.plan_snapshot_id = l.plan_snapshot_id AND psj.entitlement_only = 0
       JOIN product_sets ps ON ps.id = psj.product_set_id
      WHERE ps.owner_member_id = ? AND ps.status = 'active' AND l.product_id = ?`, [owner, productId]);
  return shape(rows.map((r: any) => ({ ...r, product_id: productId })), productId);
}

/** A one-time purchase of `productId` the member already holds (#2607's ownership rule). */
async function bought(memberId: number, productId: number): Promise<void> {
  await insertTestPurchase(
    `INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency, amount, currency, created_by)
     VALUES (?, ?, ?, 'active', 'Owned OPM', 'merchandise', 'once', 20, 'EUR', 'test')`, [gymId, memberId, productId]);
}

const sorted = (xs: { member: number | null; quantity: number }[]) => [...xs].sort((a, b) => (a.member ?? 0) - (b.member ?? 0));

beforeAll(async () => {
  gymId = await createTestGym('One per Member allocation gym');
  otherGymId = await createTestGym('One per Member allocation other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('One per Member allocation on an assignment (#3629 stage 2)', () => {
  for (const section of SECTIONS) {
    it(`${section.path}: one unit per covered member, one line each once committed`, async () => {
      const opm = await product(section, 'individual', true);
      const ordinary = await product(section, 'individual', false);
      // A quantity stored before the rule (3) is not what the assignment holds.
      const planId = await plan(section, [[opm, 3, 0], [ordinary, 3, 0]]);
      const { umId, owner, partner } = await draft(planId);
      // #3629 stage 3: held per member from the Draft on, so each unit can be priced on its own.
      expect(shape(await sectionLines(section, umId), opm)).toEqual(sorted([{ member: owner, quantity: 1 }, { member: partner, quantity: 1 }]));
      expect(shape(await sectionLines(section, umId), ordinary)).toEqual([{ member: null, quantity: 3 }]);
      await activateAssignment(gymId, umId);
      expect(await activeLines(section, owner, opm)).toEqual(sorted([{ member: owner, quantity: 1 }, { member: partner, quantity: 1 }]));
    });
  }

  it('gives an owner-only plan one unit', async () => {
    const section = SECTIONS[2];
    const opm = await product(section, 'individual', true);
    const planId = await plan(section, [[opm, 2, 0]]);
    const { umId, owner } = await draft(planId, { solo: true });
    expect(shape(await sectionLines(section, umId), opm)).toEqual([{ member: owner, quantity: 1 }]);
    await activateAssignment(gymId, umId);
    expect(await activeLines(section, owner, opm)).toEqual([{ member: owner, quantity: 1 }]);
  });

  it('adds and removes member lines as beneficiaries change, without duplicates', async () => {
    const section = SECTIONS[2];
    const opm = await product(section, 'individual', true);
    const planId = await plan(section, [[opm, 1, 0]]);
    const { umId, owner, partner } = await draft(planId, { solo: true });
    await activateAssignment(gymId, umId);
    expect(await activeLines(section, owner, opm)).toEqual([{ member: owner, quantity: 1 }]);

    expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);
    expect(await activeLines(section, owner, opm)).toEqual(sorted([{ member: owner, quantity: 1 }, { member: partner, quantity: 1 }]));
    // Adding the same member again changes nothing.
    await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner });
    expect(await activeLines(section, owner, opm)).toEqual(sorted([{ member: owner, quantity: 1 }, { member: partner, quantity: 1 }]));

    expect((await as(request.delete(`/user-memberships/${umId}/members/${partner}`))).status).toBeLessThan(300);
    expect(await activeLines(section, owner, opm)).toEqual([{ member: owner, quantity: 1 }]);
  });

  it('keeps a Shared One per Member Product one line of 1, whatever the members covered', async () => {
    const section = SECTIONS[2];
    const shared = await product(section, 'shared', true);
    const planId = await plan(section, [[shared, 2, 0]]);
    const { umId, owner } = await draft(planId);
    expect(shape(await sectionLines(section, umId), shared)).toEqual([{ member: null, quantity: 1 }]);
    await activateAssignment(gymId, umId);
    expect(await activeLines(section, owner, shared)).toEqual([{ member: null, quantity: 1 }]);
  });

  it('normalises a staff quantity to one per member and keeps the line\'s other facts', async () => {
    const section = SECTIONS[2];
    const opm = await product(section, 'individual', true);
    const planId = await plan(section, [[opm, 1, 0]]);
    const { umId, owner, partner } = await draft(planId);
    const res = await as(request.put(`/user-memberships/${umId}/${section.path}`)).send({ items: [
      { product_id: opm, assigned_member_id: owner, quantity: 5, action: 'waive' },
      { product_id: opm, assigned_member_id: partner, quantity: 4 },
    ] });
    expect(res.status).toBeLessThan(300);
    const ls = (await sectionLines(section, umId)).filter((l) => Number(l.product_id) === opm);
    expect(shape(ls, opm)).toEqual(sorted([{ member: owner, quantity: 1 }, { member: partner, quantity: 1 }]));
    expect(ls.find((l) => Number(l.assigned_member_id) === owner).action).toBe('waive');
  });

  it('refuses dropping one member\'s line but lets an Optional Product leave the plan', async () => {
    const section = SECTIONS[2];
    const opm = await product(section, 'individual', true);
    const planId = await plan(section, [[opm, 1, 0]]);
    const { umId, owner } = await draft(planId);
    const partial = await as(request.put(`/user-memberships/${umId}/${section.path}`)).send({ items: [
      { product_id: opm, assigned_member_id: owner, quantity: 1 },
    ] });
    expect(partial.status).toBe(409);
    const whole = await as(request.put(`/user-memberships/${umId}/${section.path}`)).send({ items: [] });
    expect(whole.status).toBeLessThan(300);
    expect(shape(await sectionLines(section, umId), opm)).toEqual([]);
  });

  it('is invisible to another gym', async () => {
    const section = SECTIONS[2];
    const opm = await product(section, 'individual', true);
    const planId = await plan(section, [[opm, 1, 0]]);
    const { umId } = await draft(planId);
    expect((await as(request.get(`/user-memberships/${umId}/${section.path}`), otherGymId)).status).toBe(404);
  });
});

describe('Plan-Mandatory Individual benefit allocation (#2805)', () => {
  for (const section of SECTIONS) {
    it(`${section.path}: assigns one line to every member and does not duplicate on repeat`, async () => {
      const mandatory = await product(section, 'individual', false);
      const shared = await product(section, 'shared', false);
      const planId = await plan(section, [[mandatory, 3, 1], [shared, 3, 1]]);
      const { umId, owner, partner } = await draft(planId);
      const expected = sorted([{ member: owner, quantity: 3 }, { member: partner, quantity: 3 }]);
      expect(shape(await sectionLines(section, umId), mandatory)).toEqual(expected);
      // Repeating the member addition/sync must not create another copy.
      await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner });
      expect(shape(await sectionLines(section, umId), mandatory)).toEqual(expected);
      // Shared benefit lines remain a single plan-level allocation, including when Mandatory.
      expect(shape(await sectionLines(section, umId), shared)).toEqual([{ member: null, quantity: 3 }]);
    });

    it(`${section.path}: allocates Optional Individual quantities per covered member too`, async () => {
      const optional = await product(section, 'individual', false);
      const planId = await plan(section, [[optional, 3, 0]]);
      const { umId, owner, partner } = await draft(planId);
      expect(shape(await sectionLines(section, umId), optional)).toEqual(
        sorted([{ member: owner, quantity: 3 }, { member: partner, quantity: 3 }]),
      );
    });

    it(`${section.path}: gives a one-member plan its owner's line`, async () => {
      const mandatory = await product(section, 'individual', false);
      const planId = await plan(section, [[mandatory, 3, 1]]);
      const { umId, owner } = await draft(planId, { solo: true });
      expect(shape(await sectionLines(section, umId), mandatory)).toEqual([{ member: owner, quantity: 3 }]);
    });

    it(`${section.path}: adds the missing line when a member joins an existing plan`, async () => {
      const mandatory = await product(section, 'individual', false);
      const planId = await plan(section, [[mandatory, 3, 1]]);
      const { umId, owner, partner } = await draft(planId, { solo: true });
      await activateAssignment(gymId, umId);
      expect(await activeLines(section, owner, mandatory)).toEqual([{ member: owner, quantity: 3 }]);
      expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);
      const expected = sorted([{ member: owner, quantity: 3 }, { member: partner, quantity: 3 }]);
      expect(await activeLines(section, owner, mandatory)).toEqual(expected);
      await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner });
      expect(await activeLines(section, owner, mandatory)).toEqual(expected);
    });
  }
});

describe('Already-owned One per Member Products on an assignment (#3629 stage 3)', () => {
  it('uses the Mandatory Products register for a catalogue-Mandatory item already bought standalone', async () => {
    const section = SECTIONS[1];
    const mandatory = await product(section, 'individual', false, true);
    const planId = await plan(section, [[mandatory, 1, 0]]);
    const { umId, owner, partner } = await draft(planId, { solo: true });
    await bought(owner, mandatory);
    expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);

    // The benefit itself is not One per Member. Its Already owned state still follows the
    // active cell in Mandatory Products; coverage is per member, not the family as a whole.
    const lines = (await sectionLines(section, umId)).filter((l) => Number(l.product_id) === mandatory);
    expect(lines).toHaveLength(2);
    const byMember = new Map(lines.map((line) => [Number(line.assigned_member_id), line]));
    expect(byMember.get(owner).already_owned).toBe(true);
    expect(byMember.get(partner).already_owned).toBe(false);
  });

  it('keeps coverage from a plan that Cancels at End Date until its end date', async () => {
    const section = SECTIONS[2];
    const mandatory = await product(section, 'individual', false, true);
    const sourcePlan = await plan(section, [[mandatory, 1, 0]]);
    const { owner, partner, umId: sourceAssignment } = await draft(sourcePlan, { solo: true });
    await activateAssignment(gymId, sourceAssignment);
    await db.query(
      `UPDATE plan_snapshots SET status = 'active_cancel_at_period_end',
              ends_at = DATE_ADD(UTC_DATE(), INTERVAL 30 DAY),
              assignment_status = IF(anchor_plan_snapshot_id = id, 'active_cancel_at_period_end', assignment_status)
        WHERE gym_id = ? AND anchor_plan_snapshot_id = ?`, [gymId, sourceAssignment]);

    const targetPlan = await plan(section, [[mandatory, 1, 0]]);
    const res = await as(request.post('/user-memberships')).send({
      member_id: owner, membership_plan_id: targetPlan, starts_at: today(),
    });
    expect(res.status).toBe(201);
    const targetAssignment = Number(res.body.id);
    expect((await as(request.post(`/user-memberships/${targetAssignment}/members`)).send({ member_id: partner })).status).toBe(201);

    const lines = (await sectionLines(section, targetAssignment)).filter((l) => Number(l.product_id) === mandatory);
    const byMember = new Map(lines.map((line) => [Number(line.assigned_member_id), line]));
    expect(byMember.get(owner).already_owned).toBe(true);
    expect(byMember.get(partner).already_owned).toBe(false);
  });

  for (const section of SECTIONS) {
    it(`${section.path}: the member who already holds it keeps a line at 0, the other is charged`, async () => {
      const opm = await product(section, 'individual', true);
      const planId = await plan(section, [[opm, 1, 0]]);
      const owner = await member(`Owner ${uniq()}`);
      const partner = await member(`Partner ${uniq()}`);
      await as(request.post(`/members/${owner}/family`)).send({});
      expect((await as(request.post(`/members/${owner}/family/members`)).send({ member_id: partner })).status).toBeLessThan(300);
      // The partner already bought it; the owner did not.
      await bought(partner, opm);
      const res = await as(request.post('/user-memberships')).send({ member_id: owner, membership_plan_id: planId, starts_at: today() });
      expect(res.status).toBe(201);
      const umId = Number(res.body.id);
      expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);

      const ls = (await sectionLines(section, umId)).filter((l) => Number(l.product_id) === opm);
      const byMember = new Map(ls.map((l) => [Number(l.assigned_member_id), l]));
      expect(ls).toHaveLength(2);
      expect(byMember.get(partner).already_owned).toBe(true);
      expect(Number(byMember.get(partner).quantity)).toBe(1);
      expect(Number(byMember.get(partner).final_line_price_incl_tax)).toBe(0);
      expect(byMember.get(owner).already_owned).toBe(false);
      expect(Number(byMember.get(owner).final_line_price_incl_tax)).toBeGreaterThan(0);

      // The forecast bills the owner's unit and the partner's at 0, each one line of 1.
      const sim = await as(request.get(`/user-memberships/${umId}/billing-event-simulation`));
      expect(sim.status).toBe(200);
      const first = (sim.body.dates ?? []).find((g: any) => g.lines.some((l: any) => Number(l.product_id) === opm));
      expect(first).toBeTruthy();
      const lines = first.lines.filter((l: any) => Number(l.product_id) === opm);
      expect(lines.map((l: any) => Number(l.quantity))).toEqual([1, 1]);
      const charges = lines.map((l: any) => Number(l.actual_charge)).sort((a: number, b: number) => a - b);
      expect(charges[0]).toBe(0);
      expect(charges[1]).toBeGreaterThan(0);
      const owned = lines.find((l: any) => Number(l.actual_charge) === 0);
      expect(owned.benefits.some((b: any) => b.code === 'already_owned')).toBe(true);

      // Committed, the flag stays on the snapshot.
      await activateAssignment(gymId, umId);
      const { rows } = await db.query<any>(
        `SELECT l.assigned_member_id, l.already_owned FROM ${section.snap} l
           JOIN product_set_plan_snapshots psj ON psj.plan_snapshot_id = l.plan_snapshot_id AND psj.entitlement_only = 0
           JOIN product_sets ps ON ps.id = psj.product_set_id
          WHERE ps.owner_member_id = ? AND ps.status = 'active' AND l.product_id = ? ORDER BY l.assigned_member_id`,
        [owner, opm]);
      expect(rows.map((r: any) => [Number(r.assigned_member_id), Number(r.already_owned)]))
        .toEqual([[owner, 0], [partner, 1]].sort((a, b) => a[0] - b[0]));
    });
  }

  it('a Shared One per Member Product is never marked owned', async () => {
    const section = SECTIONS[1];
    const shared = await product(section, 'shared', true);
    const planId = await plan(section, [[shared, 1, 0]]);
    const { umId } = await draft(planId);
    const ls = (await sectionLines(section, umId)).filter((l) => Number(l.product_id) === shared);
    expect(ls).toHaveLength(1);
    expect(ls[0].already_owned).toBe(false);
  });
});
