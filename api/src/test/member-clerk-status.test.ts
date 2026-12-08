// Tests for GET /members/:id/clerk-status (members.ts router)

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createMember(
  gymId: string,
  overrides: {
    clerk_user_id?: string | null;
    invitation_id?: string | null;
  } = {},
): Promise<number> {
  const email = `clerk-status-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`;
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id, invitation_id)
     VALUES (?, 'Test Member', ?, ?, ?)`,
    [
      gymId,
      email,
      overrides.clerk_user_id ?? null,
      overrides.invitation_id ?? null,
    ],
  );
  return insertId as number;
}

describe('GET /members/:id/clerk-status', () => {
  let gymId: string;
  let gymBId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Member Clerk Status Gym A');
    gymBId = await createTestGym('Member Clerk Status Gym B');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without auth', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .get(`/members/${memberId}/clerk-status`)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when user has no membership in the requested gym', async () => {
    const memberId = await createMember(gymBId);
    const res = await request
      .get(`/members/${memberId}/clerk-status`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymBId);
    expect(res.status).toBe(403);
  });

  it('returns 404 when accessing a gym B member with gym A credentials (tenant isolation)', async () => {
    const memberBId = await createMember(gymBId);
    const res = await request
      .get(`/members/${memberBId}/clerk-status`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('reports has_payment_token from the stored token without exposing it (#1574)', async () => {
    const memberId = await createMember(gymId);
    const get = () =>
      request.get(`/members/${memberId}/clerk-status`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const before = await get();
    expect(before.body.has_payment_token).toBe(false);
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_brand, card_last4)
       VALUES (?, ?, 'monei', 'tok-secret-1574', 'seq-secret-1574', 'visa', '4242')`,
      [gymId, memberId],
    );
    const after = await get();
    expect(after.body.has_payment_token).toBe(true);
    expect(JSON.stringify(after.body)).not.toContain('tok-secret-1574');
    await db.query('DELETE FROM payment_methods WHERE member_id = ?', [memberId]);
  });

  it('reports recurring_payments_enabled only with both the token and the sequence id (#4127)', async () => {
    const memberId = await createMember(gymId);
    const get = () =>
      request.get(`/members/${memberId}/clerk-status`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect((await get()).body.recurring_payments_enabled).toBe(false);

    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_brand, card_last4)
       VALUES (?, ?, 'monei', 'tok-secret-4127', NULL, 'visa', '4242')`,
      [gymId, memberId],
    );
    const tokenOnly = await get();
    expect(tokenOnly.body.has_payment_token).toBe(true);
    expect(tokenOnly.body.recurring_payments_enabled).toBe(false);

    await db.query(`UPDATE payment_methods SET sequence_id = 'seq-secret-4127' WHERE member_id = ?`, [memberId]);
    const both = await get();
    expect(both.body.recurring_payments_enabled).toBe(true);
    expect(JSON.stringify(both.body)).not.toContain('tok-secret-4127');
    expect(JSON.stringify(both.body)).not.toContain('seq-secret-4127');

    await db.query(`UPDATE payment_methods SET payment_token = NULL WHERE member_id = ?`, [memberId]);
    const sequenceOnly = await get();
    expect(sequenceOnly.body.has_payment_token).toBe(false);
    expect(sequenceOnly.body.recurring_payments_enabled).toBe(false);
    await db.query('DELETE FROM payment_methods WHERE member_id = ?', [memberId]);
  });

  it('returns 404 for a non-existent member id', async () => {
    const res = await request
      .get('/members/9999999/clerk-status')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns { status: "not_enrolled", userId: null } when clerk_user_id and invitation_id are both null', async () => {
    const memberId = await createMember(gymId, {
      clerk_user_id: null,
      invitation_id: null,
    });
    const res = await request
      .get(`/members/${memberId}/clerk-status`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'not_enrolled', userId: null, invited_at: null, enrolled_at: null, has_pending_invitation: false, has_payment_token: false, recurring_payments_enabled: false, enrolled: false, account_exists: false, invitation_state: 'unknown', account_link_created_at: null, account_link_expires_at: null, account_link_used_at: null });
  });

  it('returns { status: "invited", userId: null } when invitation_id is set but clerk_user_id is null', async () => {
    const memberId = await createMember(gymId, {
      clerk_user_id: null,
      invitation_id: 'inv_test_12345',
    });
    const res = await request
      .get(`/members/${memberId}/clerk-status`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'invited', userId: null, invited_at: null, enrolled_at: null, has_pending_invitation: true, has_payment_token: false, recurring_payments_enabled: false, enrolled: false, account_exists: false, invitation_state: 'invitation_pending', account_link_created_at: null, account_link_expires_at: null, account_link_used_at: null });
  });

  it('returns 404 for a soft-deleted member', async () => {
    const memberId = await createMember(gymId);
    await db.query(
      'UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?',
      [memberId],
    );
    const res = await request
      .get(`/members/${memberId}/clerk-status`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});
