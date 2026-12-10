// #3605: the Billing Events list reports each event's latest Payment Transaction
// date and the actor of its latest action; a transaction reports its actor.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { billingAuditState, recordPaymentOutcomeAudit } from '../api/billing-event-audit';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request, ensureTestProductSet,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let otherGymId: string;
let memberId: number;

async function insertEvent(createdAt: string, createdBy: string | null): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM charge_types WHERE code = ?', ['membership_fee']);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, charge_type_id, source, amount, created_at, created_by)
     VALUES (?, ?, ?, 'payment_recorded', ?, 'employee', 40.00, ?, ?)`,
    [gymId, memberId, await ensureTestProductSet(gymId, memberId), rows[0].id, createdAt, createdBy],
  );
  return insertId;
}

async function insertTx(eventId: number, source: string, createdBy: string | null, createdAt: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, created_at, created_by)
     VALUES (?, ?, '40.00', 'EUR', ?, 'failed', 'monei', UUID(), ?, ?, ?)`,
    [gymId, memberId, eventId, source, createdAt, createdBy],
  );
  return insertId;
}

async function listRow(eventId: number, gym = gymId) {
  const res = await request.get(`/payments/billing-events?member_id=${memberId}`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  expect(res.status).toBe(200);
  return res.body.items.find((i: any) => i.id === eventId);
}

beforeAll(async () => {
  gymId = await createTestGym('Payment Actors Gym');
  otherGymId = await createTestGym('Payment Actors Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Actor Member', ?)`,
    [gymId, `actors-${Date.now()}@test.com`],
  );
  memberId = insertId;
});

describe('Billing Event latest transaction and actor (#3605)', () => {
  it('an event with no transaction reads no date and its creator as the actor', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    const row = await listRow(id);
    expect(row.last_transaction_at).toBeNull();
    expect(row).toMatchObject({ actor: 'Ana', actor_is_job: false });
  });

  it('reports the latest transaction and the job that raised it', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    await insertTx(id, 'billing_run', 'System', '2026-11-02 03:00:00');
    const row = await listRow(id);
    expect(row.last_transaction_at).toBe('2026-11-02T03:00:00.000Z');
    expect(row).toMatchObject({ actor: null, actor_is_job: true });

    const tx = await request.get(`/payments/billing-events/${id}/transactions`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(tx.status).toBe(200);
    expect(tx.body.items[0]).toMatchObject({ source: 'billing_run', actor: null, actor_is_job: true });
  });

  it('a later manual transaction moves the date and names the staff member', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    await insertTx(id, 'billing_run', 'System', '2026-11-02 03:00:00');
    await insertTx(id, 'manual', 'Pedro', '2026-11-04 12:30:00');
    const row = await listRow(id);
    expect(row.last_transaction_at).toBe('2026-11-04T12:30:00.000Z');
    expect(row).toMatchObject({ actor: 'Pedro', actor_is_job: false });

    const tx = await request.get(`/payments/billing-events/${id}/transactions`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const byActor = tx.body.items.map((t: any) => [t.source, t.actor, t.actor_is_job]);
    expect(byActor).toEqual([['manual', 'Pedro', false], ['billing_run', null, true]]);
  });

  it('a newer audit entry on the event is its latest action', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    await insertTx(id, 'manual', 'Pedro', '2026-11-02 03:00:00');
    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, source, created_at)
       VALUES (?, 'Oscar', 'billing_event_status_changed', 'billing_event', ?, 'admin', '2026-11-05 10:00:00')`,
      [gymId, String(id)],
    );
    expect(await listRow(id)).toMatchObject({ actor: 'Oscar', actor_is_job: false, last_transaction_at: '2026-11-02T03:00:00.000Z' });

    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, source, created_at)
       VALUES (?, 'System', 'billing_event_status_changed', 'billing_event', ?, 'system', '2026-11-06 10:00:00')`,
      [gymId, String(id)],
    );
    expect(await listRow(id)).toMatchObject({ actor: null, actor_is_job: true });
  });

  // #4193: the webhook settling a member's payment is the processor, not the actor.
  it('a job outcome on a member-initiated attempt keeps the member as the actor', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    const txId = await insertTx(id, 'customer', 'Xavier Egea Vila', '2026-11-02 10:00:00');
    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, new_values, source, created_at)
       VALUES (?, 'System', 'payment_outcome_changed', 'billing_event', ?, ?, 'system', '2026-11-02 10:05:00')`,
      [gymId, String(id), JSON.stringify({ payment_request_id: txId, system_source: 'webhook' })],
    );
    expect(await listRow(id)).toMatchObject({ actor: 'Xavier Egea Vila', actor_is_job: false });
  });

  it('an attempt made while impersonating names the member and the staff member', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    const txId = await insertTx(id, 'customer', 'Oscar Segarra (impersonating Xavier Egea Vila)', '2026-11-02 10:00:00');
    const expected = { actor: 'Xavier Egea Vila (Impersonated by Oscar Segarra)', actor_is_job: false };
    expect(await listRow(id)).toMatchObject(expected);
    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, new_values, source, created_at)
       VALUES (?, 'System', 'payment_outcome_changed', 'billing_event', ?, ?, 'system', '2026-11-02 10:05:00')`,
      [gymId, String(id), JSON.stringify({ payment_request_id: txId, system_source: 'webhook' })],
    );
    expect(await listRow(id)).toMatchObject(expected);
    const tx = await request.get(`/payments/billing-events/${id}/transactions`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(tx.body.items[0]).toMatchObject(expected);
  });

  it('a job outcome on a billing-run attempt stays the job', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    const txId = await insertTx(id, 'billing_run', 'System', '2026-11-02 03:00:00');
    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, new_values, source, created_at)
       VALUES (?, 'System', 'payment_outcome_changed', 'billing_event', ?, ?, 'system', '2026-11-02 03:05:00')`,
      [gymId, String(id), JSON.stringify({ payment_request_id: txId, system_source: 'webhook' })],
    );
    expect(await listRow(id)).toMatchObject({ actor: null, actor_is_job: true });
  });

  it('the outcome entry a job writes records the attempt\'s initiator', async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    const txId = await insertTx(id, 'customer', 'Xavier Egea Vila', '2026-11-02 10:00:00');
    await db.transaction(async (tx) => {
      const before = await billingAuditState(tx, txId);
      await tx.query(`UPDATE payment_requests SET status = 'completed', provider_status = 'SUCCEEDED' WHERE id = ?`, [txId]);
      await recordPaymentOutcomeAudit(tx, txId, before, 'webhook');
    });
    const { rows } = await db.query<{ actor_name: string; source: string; new_values: any }>(
      `SELECT actor_name, source, new_values FROM audit_logs
        WHERE gym_id = ? AND entity_type = 'billing_event' AND entity_id = ? AND action = 'payment_outcome_changed'`,
      [gymId, String(id)]);
    const next = typeof rows[0].new_values === 'string' ? JSON.parse(rows[0].new_values) : rows[0].new_values;
    expect(rows[0]).toMatchObject({ actor_name: 'System', source: 'system' });
    expect(next).toMatchObject({ system_source: 'webhook', initiated_by: 'Xavier Egea Vila', payment_request_id: txId });
    expect(await listRow(id)).toMatchObject({ actor: 'Xavier Egea Vila', actor_is_job: false });
  });

  it("another gym's audit rows never reach the event", async () => {
    const id = await insertEvent('2026-11-01 09:00:00', 'Ana');
    await db.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, source, created_at)
       VALUES (?, 'Intruder', 'billing_event_status_changed', 'billing_event', ?, 'admin', '2026-11-09 10:00:00')`,
      [otherGymId, String(id)],
    );
    expect(await listRow(id)).toMatchObject({ actor: 'Ana' });
    expect(await listRow(id, otherGymId)).toBeUndefined();
  });
});
