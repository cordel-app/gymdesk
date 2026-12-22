// #4669: the Payer of a Billing Event is the Member who pays it — the Family Owner — and the
// Billing Events list names that Member by their own name, never the actor ("Job", a staff name)
// and never the beneficiary by default. A row with no recorded payer says so instead of guessing,
// every new event records its payer, and migration 587 fills a missing payer only where it is certain.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { ensureInitialEvent } from '../api/product-set-checkout';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const backfill = require('../infra/migrations/587_billing_event_payer_backfill.js');

let gymId: string;
let otherGymId: string;
const TODAY = new Date().toISOString().slice(0, 10);

const as = (gym: () => string) => ({
  get: (p: string) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()),
  post: (p: string, b: object = {}) => request.post(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()).send(b),
});
const api = as(() => gymId);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `payer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  return Number(insertId);
}

/** A family of `owner` and `kid`, through the Admin's own routes; the owner holds an active set. */
async function family(tag: string) {
  const owner = await member(`Owner ${tag}`);
  const kid = await member(`Kid ${tag}`);
  expect((await api.post(`/members/${owner}/family`)).status).toBe(201);
  expect((await api.post(`/members/${owner}/family/members`, { member_id: kid })).status).toBe(201);
  const { insertId: setId } = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gymId, owner, TODAY]);
  return { owner, kid, setId: Number(setId) };
}

async function event(memberId: number, setId: number, opts: {
  payer?: number | null; status?: string; cancelled?: boolean; createdBy?: string | null;
} = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, source, amount, product_set_id,
                                 billing_date, status, cancelled_at, created_by)
     VALUES (?, ?, ?, 'charge_created', 'system', 30, ?, ?, ?, ?, ?)`,
    [gymId, memberId, opts.payer ?? null, setId, TODAY, opts.status ?? 'scheduled',
      opts.cancelled ? new Date() : null, opts.createdBy ?? null]);
  return Number(insertId);
}

async function completedPayment(eventId: number, memberId: number, payer: number | null) {
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, payer_member_id, amount, currency, status, provider, source,
                                   billing_event_id, transaction_type, completed_at)
     VALUES (?, ?, ?, 30, 'EUR', 'completed', 'cash', 'admin', ?, 'payment', UTC_TIMESTAMP())`,
    [gymId, memberId, payer, eventId]);
}

async function listed(eventId: number) {
  const res = await api.get(`/payments/billing-events?id=${eventId}`);
  expect(res.status).toBe(200);
  const rows = res.body.items as Array<Record<string, unknown>>;
  return rows.find((r) => Number(r.id) === eventId)!;
}

async function payerOf(eventId: number): Promise<number | null> {
  const { rows } = await db.query<{ payer_member_id: number | null }>(
    'SELECT payer_member_id FROM billing_events WHERE id = ?', [eventId]);
  return rows[0].payer_member_id == null ? null : Number(rows[0].payer_member_id);
}

/** Runs migration 587 confined to this file's gym, so no other file's rows are touched. */
async function runBackfill() {
  await backfill.up({
    raw: (sql: string) => db.query(
      sql.replace(/WHERE be\.payer_member_id IS NULL/g, 'WHERE be.gym_id = ? AND be.payer_member_id IS NULL'), [gymId]),
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Billing Event payer gym');
  otherGymId = await createTestGym('Billing Event payer other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  for (const g of [gymId, otherGymId]) {
    await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM billing_events WHERE gym_id = ?', [g]);
  }
  await cleanupTestGyms();
  await db.end();
});

describe('the Billing Events list names the payer Member (#4669)', () => {
  it("shows the Family Owner's own name as payer of a child's event, with the child as the member", async () => {
    const { owner, kid, setId } = await family('list');
    const id = await event(kid, setId, { payer: owner, createdBy: 'Staff Person' });
    const row = await listed(id);
    expect(row.member_id).toBe(kid);
    expect(row.member_name).toBe('Kid list');
    expect(row.payer_member_id).toBe(owner);
    expect(row.payer_name).toBe('Owner list');
  });

  it("follows the payer Member's current name, never a stored or actor value", async () => {
    const { owner, kid, setId } = await family('rename');
    const id = await event(kid, setId, { payer: owner });
    await db.query('UPDATE members SET name = ? WHERE id = ?', ['Renamed Owner', owner]);
    expect((await listed(id)).payer_name).toBe('Renamed Owner');
  });

  it('reports no payer for an event with none recorded, rather than the beneficiary', async () => {
    const { kid, setId } = await family('none');
    const id = await event(kid, setId, { status: 'cancelled', cancelled: true });
    const row = await listed(id);
    expect(row.payer_member_id).toBeNull();
    expect(row.payer_name).toBeNull();
  });

  it('sorts by the payer name', async () => {
    const { owner: a, kid: ka, setId: sa } = await family('Aaa');
    const { owner: z, kid: kz, setId: sz } = await family('Zzz');
    await event(ka, sa, { payer: a });
    await event(kz, sz, { payer: z });
    const res = await api.get('/payments/billing-events?sort=payer&order=asc&limit=200');
    expect(res.status).toBe(200);
    const rows = res.body.items as Array<{ payer_name: string | null }>;
    const named = rows.map((r) => r.payer_name).filter((n): n is string => n != null);
    expect(named.indexOf('Owner Aaa')).toBeLessThan(named.indexOf('Owner Zzz'));
    // A row with no recorded payer sorts last.
    const firstNull = rows.findIndex((r) => r.payer_name == null);
    if (firstNull >= 0) expect(rows.slice(firstNull).every((r) => r.payer_name == null)).toBe(true);
  });

  it("never lists another gym's event", async () => {
    const { owner, kid, setId } = await family('iso');
    const id = await event(kid, setId, { payer: owner });
    const res = await as(() => otherGymId).get(`/payments/billing-events?id=${id}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('Owner iso');
  });
});

describe('new events record their payer (#4669)', () => {
  it("a Save & Pay initial event records the Family Owner when the set's member is in a family", async () => {
    const { owner, kid, setId } = await family('initial');
    const id = await db.transaction((tx) => ensureInitialEvent(tx, {
      gymId, productSetId: setId, memberId: kid, startsAt: TODAY, chargeTypeId: null, actor: 'Staff',
      charge: { amount: 10, simulationLines: [], lines: [], scheduleKey: null },
    }));
    expect(await payerOf(Number(id))).toBe(owner);
  });
});

describe('migration 587 fills a missing payer only where it is certain (#4669)', () => {
  it("records the Family Owner on a child's open obligation, the charged card's owner", async () => {
    const { owner, kid, setId } = await family('open');
    const scheduled = await event(kid, setId, { status: 'scheduled' });
    const failed = await event(kid, setId, { status: 'failed' });
    const solo = await member('Solo open');
    const soloEvent = await event(solo, setId, { status: 'overdue' });
    await runBackfill();
    expect(await payerOf(scheduled)).toBe(owner);
    expect(await payerOf(failed)).toBe(owner);
    expect(await payerOf(soloEvent)).toBe(solo);
  });

  it('records who a completed payment says paid, even when the family has changed since', async () => {
    const { owner, kid, setId } = await family('paid');
    const paidByOwner = await event(kid, setId, { status: 'paid' });
    await completedPayment(paidByOwner, kid, owner);
    const paidByKid = await event(kid, setId, { status: 'paid' });
    await completedPayment(paidByKid, kid, null);
    await runBackfill();
    expect(await payerOf(paidByOwner)).toBe(owner);
    expect(await payerOf(paidByKid)).toBe(kid);
  });

  it('leaves a closed event with no payment unresolved, and never rewrites a recorded payer', async () => {
    const { owner, kid, setId } = await family('closed');
    const cancelled = await event(kid, setId, { status: 'cancelled', cancelled: true });
    const recorded = await event(kid, setId, { status: 'scheduled', payer: kid });
    await runBackfill();
    expect(await payerOf(cancelled)).toBeNull();
    // The kid is recorded although the owner pays the family today: a recorded payer is kept.
    expect(owner).not.toBe(kid);
    expect(await payerOf(recorded)).toBe(kid);
  });
});
