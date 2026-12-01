// #3750 — a Membership Plan benefit is allocated by its Product's Sharing Type, never by a Mandatory
// flag: an Individual Product's configured quantity is granted to every member the plan covers
// (quantity 3 = 3 units per member, one line each), a Family/Shared Product's once for the plan, in
// the One-off, Session and Period sections alike; the plan line's Mandatory flag only decides whether
// the benefit may be removed, and the Membership Fee keeps its own scope. Integration: the real
// routers against MySQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateAssignment, cleanupTestGyms, createTestGym, createTestMembership, request,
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
    [gymId, name, `pbsa-${uniq()}@test.com`]);
  return Number(insertId);
}

async function product(section: Section, sharing: 'individual' | 'shared', catalogueMandatory = false): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status,
                           is_system, sharing_type, mandatory, created_by)
     VALUES (?, ?, ?, 20, 'EUR', ?, 'active', 'public', 0, ?, ?, 'test')`,
    [gymId, `PBSA ${section.type} ${uniq()}`, section.type, section.frequency, sharing, catalogueMandatory ? 1 : 0]);
  return Number(insertId);
}

/** A family plan carrying `lines` (product id, stored quantity, Plan-level Mandatory flag). */
async function plan(section: Section, lines: [number, number, number][]): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 'family')`, [gymId, `PBSA plan ${uniq()}`]);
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
  gymId = await createTestGym('Plan benefit sharing allocation gym');
  otherGymId = await createTestGym('Plan benefit sharing allocation other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Plan benefits allocated by Sharing Type (#3750)', () => {
  for (const section of SECTIONS) {
    it(`${section.path}: Individual = quantity per covered member (Mandatory or Optional), Shared = once`, async () => {
      const mandatoryIndividual = await product(section, 'individual');
      const optionalIndividual = await product(section, 'individual');
      const shared = await product(section, 'shared');
      const planId = await plan(section, [[mandatoryIndividual, 3, 1], [optionalIndividual, 2, 0], [shared, 3, 1]]);
      const { umId, owner, partner } = await draft(planId);
      const lines = await sectionLines(section, umId);
      expect(shape(lines, mandatoryIndividual)).toEqual(sorted([{ member: owner, quantity: 3 }, { member: partner, quantity: 3 }]));
      expect(shape(lines, optionalIndividual)).toEqual(sorted([{ member: owner, quantity: 2 }, { member: partner, quantity: 2 }]));
      expect(shape(lines, shared)).toEqual([{ member: null, quantity: 3 }]);

      await activateAssignment(gymId, umId);
      expect(await activeLines(section, owner, mandatoryIndividual)).toEqual(sorted([{ member: owner, quantity: 3 }, { member: partner, quantity: 3 }]));
      expect(await activeLines(section, owner, optionalIndividual)).toEqual(sorted([{ member: owner, quantity: 2 }, { member: partner, quantity: 2 }]));
      expect(await activeLines(section, owner, shared)).toEqual([{ member: null, quantity: 3 }]);
    });
  }

  it('gives a plan covering only its owner the configured quantity once', async () => {
    const section = SECTIONS[1];
    const individual = await product(section, 'individual');
    const planId = await plan(section, [[individual, 3, 0]]);
    const { umId, owner } = await draft(planId, { solo: true });
    expect(shape(await sectionLines(section, umId), individual)).toEqual([{ member: owner, quantity: 3 }]);
  });

  it('follows the covered members: a member added gets the quantity, a member removed loses their line', async () => {
    const section = SECTIONS[2];
    const individual = await product(section, 'individual');
    const shared = await product(section, 'shared');
    const planId = await plan(section, [[individual, 2, 0], [shared, 2, 0]]);
    const { umId, owner, partner } = await draft(planId, { solo: true });
    expect(shape(await sectionLines(section, umId), individual)).toEqual([{ member: owner, quantity: 2 }]);
    expect((await as(request.post(`/user-memberships/${umId}/members`)).send({ member_id: partner })).status).toBe(201);
    let lines = await sectionLines(section, umId);
    expect(shape(lines, individual)).toEqual(sorted([{ member: owner, quantity: 2 }, { member: partner, quantity: 2 }]));
    expect(shape(lines, shared)).toEqual([{ member: null, quantity: 2 }]);
    expect((await as(request.delete(`/user-memberships/${umId}/members/${partner}`))).status).toBeLessThan(300);
    lines = await sectionLines(section, umId);
    expect(shape(lines, individual)).toEqual([{ member: owner, quantity: 2 }]);
    expect(shape(lines, shared)).toEqual([{ member: null, quantity: 2 }]);
  });

  it('does not multiply a catalogue-Mandatory Shared Product, and grants a catalogue-Mandatory Individual one per member at its quantity', async () => {
    const section = SECTIONS[2];
    const sharedInsurance = await product(section, 'shared', true);
    const individualInsurance = await product(section, 'individual', true);
    const planId = await plan(section, [[sharedInsurance, 1, 1], [individualInsurance, 2, 1]]);
    const { umId, owner, partner } = await draft(planId);
    const lines = await sectionLines(section, umId);
    expect(shape(lines, sharedInsurance)).toEqual([{ member: null, quantity: 1 }]);
    expect(shape(lines, individualInsurance)).toEqual(sorted([{ member: owner, quantity: 2 }, { member: partner, quantity: 2 }]));
  });

  it('bills every member\'s units and the Shared line once, and leaves the Membership Fee as it was', async () => {
    const section = SECTIONS[2];
    const individual = await product(section, 'individual');
    const shared = await product(section, 'shared');
    const planId = await plan(section, [[individual, 1, 0], [shared, 1, 0]]);
    const { umId } = await draft(planId);
    const sim = await as(request.get(`/user-memberships/${umId}/billing-event-simulation`));
    expect(sim.status).toBe(200);
    const group = (sim.body.dates ?? []).find((g: any) => g.lines.some((l: any) => Number(l.product_id) === individual));
    expect(group).toBeTruthy();
    const individualUnits = group.lines.filter((l: any) => Number(l.product_id) === individual)
      .reduce((sum: number, l: any) => sum + Number(l.quantity), 0);
    const sharedUnits = group.lines.filter((l: any) => Number(l.product_id) === shared)
      .reduce((sum: number, l: any) => sum + Number(l.quantity), 0);
    expect(individualUnits).toBe(2);
    expect(sharedUnits).toBe(1);
    // A per-family Membership Fee is one fee, however many members the plan covers.
    const fee = group.lines.filter((l: any) => l.kind === 'membership_fee');
    expect(fee.reduce((sum: number, l: any) => sum + Number(l.quantity), 0)).toBe(1);
  });

  it('refuses removing one member\'s Optional Individual line but lets the Product leave the plan', async () => {
    const section = SECTIONS[0];
    const individual = await product(section, 'individual');
    const planId = await plan(section, [[individual, 1, 0]]);
    const { umId, owner } = await draft(planId);
    const partial = await as(request.put(`/user-memberships/${umId}/${section.path}`)).send({ items: [
      { product_id: individual, assigned_member_id: owner, quantity: 1 },
    ] });
    expect(partial.status).toBe(409);
    expect(partial.body.error).toBe('individual_line_per_member');
    const whole = await as(request.put(`/user-memberships/${umId}/${section.path}`)).send({ items: [] });
    expect(whole.status).toBeLessThan(300);
    expect(shape(await sectionLines(section, umId), individual)).toEqual([]);
  });

  it('is invisible to another gym', async () => {
    const section = SECTIONS[1];
    const individual = await product(section, 'individual');
    const planId = await plan(section, [[individual, 1, 0]]);
    const { umId } = await draft(planId);
    expect((await as(request.get(`/user-memberships/${umId}/${section.path}`), otherGymId)).status).toBe(404);
  });
});
