// #3570 — the expanded Billing Event Details reports the status the list does: a persisted
// obligation (`event_type = 'charge_created'`, no attempt yet) is `scheduled`, never null (which the Admin
// printed as the raw key `billing_events_page.status_null`). The provider statuses stay null.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { createDraft } from '../api/product-sets';

let gymId: string;
let otherGymId: string;
let eventId: number;
const TOMORROW = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();

beforeAll(async () => {
  gymId = await createTestGym('Details status gym');
  otherGymId = await createTestGym('Details status other gym');
  await createTestMembership(gymId, 'admin');
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Sched', `bds-${Date.now()}@example.com`]);
  const setId = await db.transaction(async (tx) => {
    const d = await createDraft(tx, {
      gymId, ownerMemberId: memberId, membershipPlanId: null, startsAt: TOMORROW, actor: { name: 'Test', type: 'staff' },
    });
    if (d.kind !== 'created') throw new Error(`expected created, got ${d.kind}`);
    return d.productSet.id;
  });
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, amount, source, billing_date, created_by)
     VALUES (?, ?, ?, 'charge_created', 30.00, 'system', ?, 'System')`,
    [gymId, memberId, setId, TOMORROW]);
  eventId = insertId;
});

afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('Billing Event details status (#3570)', () => {
  it('reports a scheduled obligation as scheduled, as the list does', async () => {
    const detail = await request.get(`/payments/billing-events/${eventId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('scheduled');
    expect(detail.body.payment_status).toBeNull();
    expect(detail.body.normalized_payment_status).toBeNull();
    // #4099: a scheduled obligation is non-final, so it may be cancelled.
    expect(detail.body.can_cancel).toBe(true);

    const list = await request.get('/payments/billing-events')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const row = list.body.items.find((r: any) => Number(r.id) === eventId);
    expect(row?.status).toBe(detail.body.status);
  });

  it('is not readable from another gym', async () => {
    const res = await request.get(`/payments/billing-events/${eventId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGymId);
    expect([403, 404]).toContain(res.status);
  });
});
