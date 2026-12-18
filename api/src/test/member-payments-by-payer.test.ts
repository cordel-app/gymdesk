// #4645 stage 1 — Admin → Members → Payments lists the Billing Events the Member *pays*
// (`payer_member_id`, else the beneficiary for a row written before the column), never an
// event only because the Member is its beneficiary. The tab's list, its chart's ledger and its
// badge read the same set; Home's pending-payment link opens the payer's card; the Family tab
// reports when each person joined.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let owner: number;
let kid: number;
let solo: number;
let kidPlanEvent: number;   // the kid's plan, paid by the owner
let ownerOwnEvent: number;  // the owner's own charge
let legacyKidEvent: number; // written before payer_member_id: the kid paid
let failedKidEvent: number; // failed, paid by the owner

const get = (p: string, gym = gymId) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const post = (p: string, b: object = {}) => request.post(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(b);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `mpp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  return insertId as number;
}

const sets = new Map<number, number>();
/** The beneficiary's Product Set: a plan charge always hangs off one (`chk_billing_events_product_set`). */
async function productSet(beneficiary: number): Promise<number> {
  if (!sets.has(beneficiary)) {
    const { insertId } = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', '2026-01-01')`,
      [gymId, beneficiary]);
    sets.set(beneficiary, insertId as number);
  }
  return sets.get(beneficiary)!;
}

async function event(beneficiary: number, payer: number | null, opts: { status?: string; billing_date?: string } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, payer_member_id, product_set_id, event_type, source, amount, billing_date${opts.status ? ', status' : ''})
     VALUES (?, ?, ?, ?, 'charge_created', 'system', 20.00, ?${opts.status ? ', ?' : ''})`,
    [gymId, beneficiary, payer, await productSet(beneficiary), opts.billing_date ?? '2026-01-15', ...(opts.status ? [opts.status] : [])]);
  return insertId as number;
}

const ids = (body: any): number[] => (body.items as any[]).map((r) => Number(r.id));

beforeAll(async () => {
  gymId = await createTestGym('Member payments by payer gym');
  otherGymId = await createTestGym('Member payments by payer other gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
  owner = await member('Owner');
  kid = await member('Kid');
  solo = await member('Solo');
  expect((await post(`/members/${owner}/family`)).status).toBeLessThan(300);
  expect((await post(`/members/${owner}/family/members`, { member_id: kid })).status).toBeLessThan(300);

  kidPlanEvent = await event(kid, owner);
  ownerOwnEvent = await event(owner, owner);
  legacyKidEvent = await event(kid, null);
  await event(solo, null);
  // Last: a fixture write that leaves `status` to the sync re-derives every drifted row.
  failedKidEvent = await event(kid, owner, { status: 'failed' });
});

afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('Member card Payments tab by payer (#4645)', () => {
  it("lists the owner's own events and the kid's plan charges the owner pays", async () => {
    const res = await get(`/payments/billing-events?payer_member_id=${owner}&limit=200`);
    expect(res.status).toBe(200);
    expect(ids(res.body).sort()).toEqual([kidPlanEvent, ownerOwnEvent, failedKidEvent].sort());
    expect(res.body.total).toBe(3);
  });

  it('does not list an event to the kid only because the kid is its beneficiary', async () => {
    const res = await get(`/payments/billing-events?payer_member_id=${kid}&limit=200`);
    expect(res.status).toBe(200);
    // Only the legacy row with no recorded payer, which falls back to the beneficiary.
    expect(ids(res.body)).toEqual([legacyKidEvent]);
    expect(res.body.total).toBe(1);
  });

  it('leaves history untouched: the fallback is read-only', async () => {
    const { rows } = await db.query<any>('SELECT payer_member_id FROM billing_events WHERE id = ?', [legacyKidEvent]);
    expect(rows[0].payer_member_id).toBeNull();
  });

  it('pages over the payer set: total counts every row, items honour limit/offset', async () => {
    const page = await get(`/payments/billing-events?payer_member_id=${owner}&limit=2&offset=0`);
    expect(page.body.total).toBe(3);
    expect(page.body.items).toHaveLength(2);
    const rest = await get(`/payments/billing-events?payer_member_id=${owner}&limit=2&offset=2`);
    expect(rest.body.items).toHaveLength(1);
  });

  it('keeps member_id as the beneficiary filter for Payments → Billing Events', async () => {
    const res = await get(`/payments/billing-events?member_id=${kid}&limit=200`);
    expect(ids(res.body).sort()).toEqual([kidPlanEvent, legacyKidEvent, failedKidEvent].sort());
  });

  it("reads the chart's ledger from the same payer set", async () => {
    const ownerRes = await get(`/payments/members/${owner}/timeline`);
    expect(ownerRes.status).toBe(200);
    const kidRes = await get(`/payments/members/${kid}/timeline`);
    expect(kidRes.status).toBe(200);
    const pointIds = (body: any) => (body.points as any[])
      .map((pt) => pt.billing_event_id).filter((id: unknown) => id != null).map(Number).sort();
    expect(pointIds(ownerRes.body)).toEqual([kidPlanEvent, ownerOwnEvent, failedKidEvent].sort());
    expect(pointIds(kidRes.body)).toEqual([legacyKidEvent]);
  });

  it("counts the tab badge's failed events on the payer, not the beneficiary", async () => {
    const ownerCounts = await get(`/members/${owner}/tab-counts`);
    expect(ownerCounts.status).toBe(200);
    expect(ownerCounts.body.payments).toBe(1);
    const kidCounts = await get(`/members/${kid}/tab-counts`);
    expect(kidCounts.body.payments ?? 0).toBe(0);
  });

  it("links Home's problem event to the payer's card", async () => {
    const res = await get('/dashboard/home');
    expect(res.status).toBe(200);
    const row = (res.body.problem_billing_events?.events ?? []).find((e: any) => e.billing_event_id === failedKidEvent);
    expect(row).toBeDefined();
    expect(row.member_id).toBe(kid);
    expect(row.payer_member_id).toBe(owner);
  });

  it('is scoped to the gym: another gym sees none of these events', async () => {
    const res = await get(`/payments/billing-events?payer_member_id=${owner}&limit=200`, otherGymId);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(0);
  });

  it('refuses an unauthenticated read', async () => {
    const res = await request.get(`/payments/billing-events?payer_member_id=${owner}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

describe('Family tab Joined family (#4645)', () => {
  it("reports each member's joined_at, the owner's included", async () => {
    const res = await get(`/members/${owner}/family`);
    expect(res.status).toBe(200);
    const members = res.body.family.members as any[];
    expect(members).toHaveLength(2);
    for (const m of members) {
      expect(typeof m.joined_at).toBe('string');
      expect(Number.isNaN(Date.parse(m.joined_at))).toBe(false);
    }
    const { rows } = await db.query<any>('SELECT member_id, created_at FROM family_members WHERE gym_id = ?', [gymId]);
    for (const r of rows) {
      const m = members.find((x) => x.member_id === Number(r.member_id));
      expect(new Date(m.joined_at).getTime()).toBe(new Date(r.created_at).getTime());
    }
  });
});
