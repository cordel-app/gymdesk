// #4668: Billing Events → Export to Excel. `GET /payments/billing-events/export` returns every
// event the list's filters select — all of them, not one page — in the list's order, with the
// payer kept apart from the Member the event is for; a staff view, scoped to the caller's gym.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  ensureTestProductSet,
  request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let memberRoleGymId: string;
let trainerGymId: string;
let accountantGymId: string;
let ana: number;
let kid: number;
let bob: number;
let lockerEvent: number;  // Ana, Paid, 20.00, 2026-03-10, "Locker Rental"
let kidEvent: number;     // Kid, paid by Ana, Failed, 45.50, 2026-04-15
let bobEvent: number;     // Bob, Scheduled, 150.00, 2026-05-01
let otherGymEvent: number;

const get = (path: string, gym = gymId) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(gym: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `bex-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  return insertId as number;
}

async function event(
  gym: string, memberId: number,
  opts: { payer?: number | null; attempt: 'completed' | 'failed' | null; amount: string; billingDate: string; line: string },
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, member_id, payer_member_id, product_set_id, event_type, source, created_by, amount, billing_date)
     VALUES (?, ?, ?, ?, ?, 'system', 'System', ?, ?)`,
    [gym, memberId, opts.payer ?? null, await ensureTestProductSet(gym, memberId), opts.attempt ? 'payment_recorded' : 'charge_created', opts.amount, opts.billingDate],
  );
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, amount) VALUES (?, ?, 'product', ?, ?)`,
    [gym, insertId, opts.line, opts.amount],
  );
  // The persisted status is derived from the attempts: a recorded payment's completed or failed
  // attempt makes it Paid or Failed; a charge with no attempt is a Scheduled obligation.
  if (opts.attempt) {
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, status, provider, provider_order, page_token,
          page_token_expires, source, billing_event_id, payment_method_code, payment_method_name, created_by)
       VALUES (?, ?, ?, 'EUR', ?, 'monei', UUID(), UUID(), DATE_ADD(NOW(), INTERVAL 10 MINUTE),
               'admin', ?, 'card', 'Card', 'System')`,
      [gym, opts.payer ?? memberId, opts.amount, opts.attempt, insertId],
    );
  }
  return insertId as number;
}

const ids = (body: any): number[] => (body.items as Array<{ id: number }>).map((r) => Number(r.id));

beforeAll(async () => {
  gymId = await createTestGym('Billing export gym');
  otherGymId = await createTestGym('Billing export other gym');
  memberRoleGymId = await createTestGym('Billing export member-role gym');
  trainerGymId = await createTestGym('Billing export trainer gym');
  accountantGymId = await createTestGym('Billing export accountant gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(memberRoleGymId, 'member');
  await createTestMembership(trainerGymId, 'trainer_performance');
  await createTestMembership(accountantGymId, 'accountant');

  ana = await member(gymId, 'Ana Export');
  kid = await member(gymId, 'Kid Export');
  bob = await member(gymId, 'Bob Export');
  lockerEvent = await event(gymId, ana, { attempt: 'completed', amount: '20.00', billingDate: '2026-03-10', line: 'Locker Rental' });
  kidEvent = await event(gymId, kid, { payer: ana, attempt: 'failed', amount: '45.50', billingDate: '2026-04-15', line: 'Kids Plan' });
  bobEvent = await event(gymId, bob, { attempt: null, amount: '150.00', billingDate: '2026-05-01', line: 'Personal Training' });

  // Another gym's event that matches every filter below must never be exported.
  const other = await member(otherGymId, 'Other Gym Export');
  otherGymEvent = await event(otherGymId, other, { attempt: 'completed', amount: '20.00', billingDate: '2026-03-10', line: 'Locker Rental' });
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /payments/billing-events/export — #4668', () => {
  it('with no filter, exports every event of the gym in every status, in the list order', async () => {
    const res = await get('/payments/billing-events/export');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    // Default sort: billing date, newest first — the list's.
    expect(ids(res.body)).toEqual([bobEvent, kidEvent, lockerEvent]);
    const list = await get('/payments/billing-events?limit=200');
    expect(ids(res.body)).toEqual(ids(list.body));
  });

  it('exports all matching events across pagination, not only one page', async () => {
    const pages: number[] = [];
    for (const offset of [0, 1, 2]) {
      const page = await get(`/payments/billing-events?limit=1&offset=${offset}`);
      expect(page.body.items).toHaveLength(1);
      expect(page.body.total).toBe(3);
      pages.push(...ids(page.body));
    }
    const res = await get('/payments/billing-events/export?limit=1&offset=1');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(pages);
  });

  it('applies the list filters — status, product, member, date and amount ranges — as the list does', async () => {
    const queries = [
      'status=failed',
      'status=failed,scheduled',
      'product=locker',
      `member_id=${kid}`,
      'from=2026-04-01&to=2026-04-30',
      'amount_min=40&amount_max=200',
      'product=e&status=paid',
    ];
    const expected: Record<string, number[]> = {
      'status=failed': [kidEvent],
      'status=failed,scheduled': [bobEvent, kidEvent],
      'product=locker': [lockerEvent],
      [`member_id=${kid}`]: [kidEvent],
      'from=2026-04-01&to=2026-04-30': [kidEvent],
      'amount_min=40&amount_max=200': [bobEvent, kidEvent],
      'product=e&status=paid': [lockerEvent],
    };
    for (const q of queries) {
      const res = await get(`/payments/billing-events/export?${q}`);
      expect(res.status, q).toBe(200);
      expect(ids(res.body), q).toEqual(expected[q]);
      const list = await get(`/payments/billing-events?${q}&limit=200`);
      expect(ids(res.body), q).toEqual(ids(list.body));
    }
  });

  it('follows the list sort', async () => {
    const res = await get('/payments/billing-events/export?sort=amount&order=asc');
    expect(ids(res.body)).toEqual([lockerEvent, kidEvent, bobEvent]);
  });

  it('keeps the payer apart from the Member the event is for', async () => {
    const res = await get('/payments/billing-events/export');
    const byId = new Map((res.body.items as any[]).map((r) => [Number(r.id), r]));
    expect(byId.get(kidEvent)).toMatchObject({ member_id: kid, member_name: 'Kid Export', payer_member_id: ana, payer_name: 'Ana Export' });
    // #4669: no recorded payer is reported as none, never as the Member.
    expect(byId.get(bobEvent)).toMatchObject({ member_id: bob, payer_member_id: null, payer_name: null });
    expect(byId.get(lockerEvent)).toMatchObject({ amount: '20.00', billing_date: '2026-03-10', status: 'paid' });
  });

  it('answers an empty result as an empty list, not an error', async () => {
    const res = await get('/payments/billing-events/export?product=nothing-like-this');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], total: 0 });
  });

  it('rejects a filter the list rejects', async () => {
    expect((await get('/payments/billing-events/export?status=bogus')).status).toBe(400);
  });

  it("never exports another gym's events", async () => {
    const own = await get('/payments/billing-events/export?product=locker');
    expect(ids(own.body)).toEqual([lockerEvent]);
    const other = await get('/payments/billing-events/export', otherGymId);
    expect(other.status).toBe(200);
    expect(ids(other.body)).toEqual([otherGymEvent]);
  });

  it('is refused without a token, to a member and to a role without Payments access', async () => {
    expect((await request.get('/payments/billing-events/export').set('x-gym-id', gymId)).status).toBe(401);
    expect((await get('/payments/billing-events/export', memberRoleGymId)).status).toBe(403);
    expect((await get('/payments/billing-events/export', trainerGymId)).status).toBe(403);
  });

  it('is open to a read-only Payments role (accountant)', async () => {
    const res = await get('/payments/billing-events/export', accountantGymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], total: 0 });
  });
});
