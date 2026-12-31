// #4645 stage 2: an owner change keeps the financial attribution of everything written before it.
// Existing Billing Events (paid or pending) keep their payer, events written after it are the new
// owner's, existing Purchases keep their owner, and the change is allowed with pending charges.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { executeDueScheduledEvents } from '../api/scheduled-event-execution';

const provider = vi.hoisted(() => ({ calls: [] as Array<{ paymentToken: string }> }));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (input: { paymentToken: string }) => {
      provider.calls.push(input);
      return { success: true, providerRef: `ref-${provider.calls.length}`, providerStatus: 'SUCCEEDED' };
    },
  }),
}));

let gymId: string;
let otherGymId: string;
let chargeTypeId: number;
const TODAY = new Date().toISOString().slice(0, 10);

const as = (gym: () => string) => ({
  get: (p: string) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()),
  post: (p: string, b: object = {}) => request.post(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()).send(b),
  put: (p: string, b: object = {}) => request.put(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()).send(b),
});
const api = as(() => gymId);

async function member(name: string, cardToken: string | null = null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `foca-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  if (cardToken) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', ?, 'seq')`,
      [gymId, insertId, cardToken]);
  }
  return Number(insertId);
}

/** A family of `owner` and `kid`, through the Admin's own routes; the owner holds an active set. */
async function family(tag: string, opts: { kidCard?: boolean } = {}) {
  const owner = await member(`Owner ${tag}`, `tok-owner-${tag}`);
  const kid = await member(`Kid ${tag}`, opts.kidCard ? `tok-kid-${tag}` : null);
  expect((await api.post(`/members/${owner}/family`)).status).toBe(201);
  expect((await api.post(`/members/${owner}/family/members`, { member_id: kid })).status).toBe(201);
  const { insertId: setId } = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gymId, owner, TODAY]);
  return { owner, kid, setId: Number(setId) };
}

/** A charge of `setId` on `billingDate`, as the materialiser writes it, with no recorded payer (a legacy row). */
async function legacyCharge(memberId: number, setId: number, billingDate: string, status: string | null = 'scheduled') {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, status, payment_method)
     VALUES (?, ?, 'charge_created', 'system', 30, ?, ?, ?, 'automated')`, [gymId, memberId, setId, billingDate, status]);
  return Number(insertId);
}

async function payerOf(eventId: number): Promise<number | null> {
  const { rows } = await db.query<{ payer_member_id: number | null }>(
    'SELECT payer_member_id FROM billing_events WHERE id = ?', [eventId]);
  return rows[0].payer_member_id == null ? null : Number(rows[0].payer_member_id);
}

beforeAll(async () => {
  gymId = await createTestGym('Owner change attribution gym');
  otherGymId = await createTestGym('Owner change attribution other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  chargeTypeId = Number(rows[0].id);
});
beforeEach(() => { provider.calls.length = 0; });
afterAll(async () => {
  for (const g of [gymId, otherGymId]) {
    await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM billing_events WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM purchases WHERE gym_id = ?', [g]);
  }
  await cleanupTestGyms();
  await db.end();
});

describe('owner change with pending charges (#4645 §1)', () => {
  it('changes the owner while charges are scheduled, even to a member with no stored card', async () => {
    const { owner, kid, setId } = await family('a');
    const scheduled = await legacyCharge(owner, setId, '2999-01-01');
    const res = await api.put(`/members/${owner}/family/owner`, { member_id: kid });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.family.owner_member_id).toBe(kid);
    // The pending charge is still the outgoing owner's.
    expect(await payerOf(scheduled)).toBe(owner);
  });

  it('changes the owner while a payment of the family is in flight, and the attempt keeps its payer', async () => {
    const { owner, kid, setId } = await family('b', { kidCard: true });
    const event = await legacyCharge(owner, setId, TODAY, 'pending');
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, payer_member_id, amount, currency, billing_event_id, status, source, provider, provider_order, attempt)
       VALUES (?, ?, ?, 30, 'EUR', ?, 'pending', 'billing_run', 'monei', ?, 1)`, [gymId, owner, owner, event, `ord-${Date.now()}`]);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);
    expect(await payerOf(event)).toBe(owner);
    const { rows } = await db.query<any>('SELECT payer_member_id FROM payment_requests WHERE billing_event_id = ?', [event]);
    expect(rows.map((r) => Number(r.payer_member_id))).toEqual([owner]);
  });
});

describe('existing Billing Events keep their payer (#4645 §1)', () => {
  it('never rewrites a recorded payer, paid or pending', async () => {
    const { owner, kid, setId } = await family('c', { kidCard: true });
    const { insertId: paid } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, source, amount, product_set_id, status)
       VALUES (?, ?, ?, 'payment_recorded', 'provider', 30, ?, 'paid')`, [gymId, kid, owner, setId]);
    const { insertId: pending } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, source, amount, product_set_id, billing_date, status)
       VALUES (?, ?, ?, 'charge_created', 'system', 30, ?, '2999-02-01', 'scheduled')`, [gymId, kid, owner, setId]);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);
    expect(await payerOf(Number(paid))).toBe(owner);
    expect(await payerOf(Number(pending))).toBe(owner);
  });

  it('leaves a settled legacy row unrecorded (its payer is still read as its beneficiary)', async () => {
    const { owner, kid, setId } = await family('d', { kidCard: true });
    const { insertId: settled } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, status)
       VALUES (?, ?, 'payment_recorded', 'provider', 30, ?, 'paid')`, [gymId, owner, setId]);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);
    expect(await payerOf(Number(settled))).toBeNull();
  });

  it('collects a charge written before the change from the original payer\'s card, when it falls due after it', async () => {
    const { owner, kid, setId } = await family('e', { kidCard: true });
    const due = await legacyCharge(owner, setId, TODAY);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);

    await executeDueScheduledEvents({ today: TODAY, gymId });

    expect(provider.calls.map((c) => c.paymentToken)).toEqual(['tok-owner-e']);
    expect(await payerOf(due)).toBe(owner);
    const { rows } = await db.query<any>(
      'SELECT payer_member_id, status FROM payment_requests WHERE billing_event_id = ?', [due]);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].payer_member_id)).toBe(owner);
  });

  it('the Pay now modal reads the original payer\'s card for a charge written before the change', async () => {
    // The new owner has no card: Automated is available only because the outgoing owner's card pays.
    const { owner, kid, setId } = await family('f');
    const { insertId: failed } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, charge_type_id, product_set_id, billing_date, status)
       VALUES (?, ?, 'failed_billing', 'system', 30, ?, ?, ?, 'failed')`, [gymId, owner, chargeTypeId, setId, TODAY]);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);
    const res = await api.get(`/payments/billing-events/${failed}/pay-now`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const monei = res.body.payment_methods.find((m: any) => m.code === 'monei');
    expect(monei?.available).toBe(true);
  });
});

describe('Billing Events written after the change are the new owner\'s (#4645 §1)', () => {
  it('a staff-recorded event resolves the owner in force when it is written', async () => {
    const { owner, kid } = await family('g', { kidCard: true });
    const before = await api.post('/billing-events',
      { event_type: 'charge_created', member_id: owner, charge_type_id: chargeTypeId, amount: 12 });
    expect(before.status, JSON.stringify(before.body)).toBe(201);
    expect(await payerOf(Number(before.body.id))).toBe(owner);

    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);

    const after = await api.post('/billing-events',
      { event_type: 'charge_created', member_id: owner, charge_type_id: chargeTypeId, amount: 12 });
    expect(after.status, JSON.stringify(after.body)).toBe(201);
    expect(await payerOf(Number(after.body.id))).toBe(kid);
    // The earlier one did not move.
    expect(await payerOf(Number(before.body.id))).toBe(owner);
  });
});

describe('Purchases keep their owner (#4645 §1)', () => {
  it('an existing purchase keeps its owner_member_id across the change', async () => {
    const { owner, kid } = await family('h', { kidCard: true });
    const { insertId: purchase } = await db.query(
      `INSERT INTO purchases (gym_id, owner_member_id, status, name, created_at, created_by)
       VALUES (?, ?, 'completed', 'Earlier purchase', UTC_TIMESTAMP(), 'Test')`, [gymId, owner]);
    expect((await api.put(`/members/${owner}/family/owner`, { member_id: kid })).status).toBe(200);
    const { rows } = await db.query<any>('SELECT owner_member_id FROM purchases WHERE id = ?', [purchase]);
    expect(Number(rows[0].owner_member_id)).toBe(owner);
  });
});

describe('tenancy', () => {
  it('another gym cannot change the owner of this gym\'s family', async () => {
    const { owner, kid, setId } = await family('i');
    const scheduled = await legacyCharge(owner, setId, '2999-03-01');
    const res = await as(() => otherGymId).put(`/members/${owner}/family/owner`, { member_id: kid });
    expect([403, 404]).toContain(res.status);
    expect(await payerOf(scheduled)).toBeNull();
  });
});
