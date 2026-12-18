// #4645 stage 4 (§7): the Family tab's Remove member and Add member dialogs list the payments that
// stay with whoever owes them through the change — name, amount and total — and the change itself
// moves none of them. Scenarios from the issue's acceptance criteria.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const TODAY = new Date().toISOString().slice(0, 10);
const PAST = '2020-01-15';
const FUTURE = '2999-01-01';

const as = (gym: () => string) => ({
  get: (p: string) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()),
  post: (p: string, b: object = {}) => request.post(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()).send(b),
  del: (p: string) => request.delete(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym()),
});
const api = as(() => gymId);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `pend-${Date.now()}-${(seq += 1)}@test.com`]);
  // A stored card, so no removal is refused for want of one.
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', ?, 'seq')`,
    [gymId, insertId, `tok-${insertId}`]);
  return Number(insertId);
}

interface EventOpts {
  memberId: number; payer?: number | null; name: string; amount: number; status: string | null;
  eventType?: string; billingDate?: string | null; cancelled?: boolean; setId?: number | null;
}
async function event(o: EventOpts): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, name, source, amount, billing_date, status, cancelled_at, product_set_id)
     VALUES (?, ?, ?, ?, ?, 'system', ?, ?, ?, ?, ?)`,
    [gymId, o.memberId, o.payer ?? null, o.eventType ?? 'charge_created', o.name, o.amount,
      o.billingDate === undefined ? PAST : o.billingDate, o.status, o.cancelled ? new Date() : null, o.setId ?? null]);
  return Number(insertId);
}

async function payerOf(eventId: number): Promise<number | null> {
  const { rows } = await db.query<{ payer_member_id: number | null }>('SELECT payer_member_id FROM billing_events WHERE id = ?', [eventId]);
  return rows[0].payer_member_id == null ? null : Number(rows[0].payer_member_id);
}

beforeAll(async () => {
  gymId = await createTestGym('Family pending payments gym');
  otherGymId = await createTestGym('Family pending payments other gym');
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

describe('Remove member — the owner\'s pending payments (#4645 §7)', () => {
  let owner: number;
  let kid: number;
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    owner = await member('Olga Owner');
    kid = await member('Kim Kid');
    expect((await api.post(`/members/${owner}/family`)).status).toBe(201);
    expect((await api.post(`/members/${owner}/family/members`, { member_id: kid })).status).toBe(201);
    const { insertId } = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gymId, owner, PAST]);
    const s = { setId: Number(insertId) };
    // Owed by the owner now: a failed charge for the kid's plan (the owner is its payer), an overdue
    // and a due scheduled charge of their own, and a legacy failed charge of the kid's with no payer
    // recorded (it resolves to the owner while the kid belongs to the family).
    ids.kidPlan = await event({ ...s, memberId: kid, payer: owner, name: 'Kid plan · March', amount: 30, status: 'failed', eventType: 'failed_billing' });
    ids.overdue = await event({ ...s, memberId: owner, payer: owner, name: 'Owner plan · February', amount: 45.5, status: 'overdue' });
    ids.dueToday = await event({ ...s, memberId: owner, payer: owner, name: 'Owner plan · Today', amount: 10.25, status: 'scheduled', billingDate: TODAY });
    ids.legacy = await event({ ...s, memberId: kid, payer: null, name: 'Legacy locker', amount: 5, status: 'failed', eventType: 'failed_billing' });
    // Not owed now: paid, cancelled, a future scheduled charge, and the kid's own payment.
    ids.paid = await event({ ...s, memberId: owner, payer: owner, name: 'Paid one', amount: 99, status: 'failed', eventType: 'failed_billing' });
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, payer_member_id, amount, currency, billing_event_id, status, source, provider, provider_order, attempt)
       VALUES (?, ?, ?, 99, 'EUR', ?, 'completed', 'billing_run', 'monei', ?, 1)`, [gymId, owner, owner, ids.paid, `ord-${Date.now()}`]);
    ids.cancelled = await event({ ...s, memberId: owner, payer: owner, name: 'Cancelled one', amount: 7, status: 'failed', eventType: 'failed_billing', cancelled: true });
    ids.future = await event({ ...s, memberId: owner, payer: owner, name: 'Future one', amount: 8, status: 'scheduled', billingDate: FUTURE });
    ids.kidOwn = await event({ ...s, memberId: kid, payer: kid, name: 'Kid own purchase', amount: 12, status: 'failed', eventType: 'failed_billing' });
  });

  it('lists, before the confirm, every payment the owner owes now with its name, amount and the total', async () => {
    const res = await api.get(`/members/${owner}/family/members/${kid}/removal`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const p = res.body.removal.pending_payments;
    expect(p.payer_member_id).toBe(owner);
    expect(p.payer_name).toBe('Olga Owner');
    expect(p.items.map((i: any) => i.billing_event_id).sort()).toEqual(
      [ids.kidPlan, ids.overdue, ids.dueToday, ids.legacy].sort());
    const kidPlan = p.items.find((i: any) => i.billing_event_id === ids.kidPlan);
    expect(kidPlan).toMatchObject({ name: 'Kid plan · March', amount: '30.00' });
    expect(p.total).toBe('90.75');
  });

  it('keeps every one of them the owner\'s once the member has left', async () => {
    const res = await api.del(`/members/${owner}/family/members/${kid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await payerOf(ids.kidPlan)).toBe(owner);
    expect(await payerOf(ids.overdue)).toBe(owner);
    // The legacy charge resolved to the owner; it is recorded as theirs rather than following the kid.
    expect(await payerOf(ids.legacy)).toBe(owner);
    expect(await payerOf(ids.kidOwn)).toBe(kid);
    const after = await api.get(`/members/${kid}/family`);
    expect(after.body.family.owner_member_id).toBe(kid);
  });

  it('is another gym\'s family to nobody: 404 from a different gym', async () => {
    const res = await as(() => otherGymId).get(`/members/${owner}/family/members/${kid}/removal`);
    expect(res.status).toBe(404);
  });
});

describe('Add member — the joining member\'s pending payments (#4645 §7)', () => {
  it('lists what the joining member owes and leaves it theirs after the join, not the family owner\'s', async () => {
    const owner = await member('Dana Destination');
    const joining = await member('Jo Joining');
    expect((await api.post(`/members/${owner}/family`)).status).toBe(201);
    expect((await api.post(`/members/${joining}/family`)).status).toBe(201);
    // A failed one-time purchase, written before payer_member_id existed: it resolves
    // to the joining member (the owner of their own family) today.
    const failed = await event({
      memberId: joining, payer: null, name: 'Protein bar', amount: 3.5, status: 'failed',
      eventType: 'product_purchase', billingDate: null,
    });
    const ownerOwn = await event({ memberId: owner, payer: owner, name: 'Owner debt', amount: 20, status: 'failed', eventType: 'product_purchase' });

    const preview = await api.get(`/members/${owner}/family/members/joining/${joining}`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const p = preview.body.join.pending_payments;
    expect(p.payer_member_id).toBe(joining);
    expect(p.items).toEqual([expect.objectContaining({ billing_event_id: failed, name: 'Protein bar', amount: '3.50' })]);
    expect(p.total).toBe('3.50');

    const res = await api.post(`/members/${owner}/family/members`, { member_id: joining });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await payerOf(failed)).toBe(joining);
    expect(await payerOf(ownerOwn)).toBe(owner);
  });
});
