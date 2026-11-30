// #3638: GET /payments/billing-events sorts by the clicked column, alongside
// the filters and the page.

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

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createMember(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)`,
    [gymId, name, `bes-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId;
}

async function insertEvent(gymId: string, memberId: number, amount: string, billingDate: string, createdBy: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, member_id, product_set_id, event_type, source, created_by, amount, billing_date)
     VALUES (?, ?, ?, 'payment_recorded', 'employee', ?, ?, ?)`,
    [gymId, memberId, await ensureTestProductSet(gymId, memberId), createdBy, amount, billingDate],
  );
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, amount)
     VALUES (?, ?, 'product', 'Locker Rental', ?)`,
    [gymId, insertId, amount],
  );
  return insertId;
}

describe('GET /payments/billing-events — #3638 sort', () => {
  let gymId: string;
  let a: number; // Ana, 100.00, 2026-03-10, by Zed
  let b: number; // Bob, 9.50, 2026-05-01, by Alice
  let c: number; // Carl, 20.00, 2026-04-15, by Mia

  beforeAll(async () => {
    gymId = await createTestGym('Billing sort gym');
    await createTestMembership(gymId, 'admin');
    a = await insertEvent(gymId, await createMember(gymId, 'Ana Sort'), '100.00', '2026-03-10', 'Zed');
    b = await insertEvent(gymId, await createMember(gymId, 'Bob Sort'), '9.50', '2026-05-01', 'Alice');
    c = await insertEvent(gymId, await createMember(gymId, 'Carl Sort'), '20.00', '2026-04-15', 'Mia');
  });

  async function ids(query: string): Promise<number[]> {
    const res = await request
      .get(`/payments/billing-events?${query}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    return (res.body.items as Array<{ id: number }>).map((r) => r.id);
  }

  it('keeps the billing date, newest first, when no column is chosen', async () => {
    expect(await ids('')).toEqual([b, c, a]);
  });

  it('sorts by amount numerically, both ways', async () => {
    expect(await ids('sort=amount&order=asc')).toEqual([b, c, a]);
    expect(await ids('sort=amount')).toEqual([a, c, b]);
  });

  it('sorts by member and by actor', async () => {
    expect(await ids('sort=member&order=asc')).toEqual([a, b, c]);
    expect(await ids('sort=actor&order=asc')).toEqual([b, c, a]);
    expect(await ids('sort=actor&order=desc')).toEqual([a, c, b]);
  });

  it('sorts within the active filters and pages the sorted list', async () => {
    expect(await ids('sort=amount&order=asc&amount_min=10')).toEqual([c, a]);
    expect(await ids('sort=amount&order=asc&limit=1&offset=1')).toEqual([c]);
  });

  it('refuses an unknown sort column', async () => {
    const res = await request
      .get('/payments/billing-events?sort=secret_column')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });
});
