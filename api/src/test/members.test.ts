// Tests for members.ts router

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
  snapshotTestAssignment,
} from './helpers';
import { STAFF_MEMBER_REQUIRED_FIELDS } from '../domain/memberProfileCompletion';
import { testAssignmentWrite } from './assignmentFixture';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ─── Shared setup helpers ─────────────────────────────────────────────────────

async function createMember(
  gymId: string,
  overrides: {
    clerk_user_id?: string | null;
    invitation_id?: string | null;
  } = {},
): Promise<number> {
  const email = `member-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`;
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

async function createUserMembership(
  gymId: string,
  memberId: number,
  status: string,
): Promise<void> {
  const { insertId } = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, status, starts_at)
     VALUES (?, ?, ?, CURDATE())`,
    [gymId, memberId, status],
  );
  // #2125 M6b-13: the enrollment status and the New Member rule read the plan snapshot.
  await snapshotTestAssignment(Number(insertId));
}

// ─── Auth and access guards ───────────────────────────────────────────────────

describe('Auth and access guards', () => {
  let gymId: string;
  let gymNoAccess: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Auth Gym');
    await createTestMembership(gymId, 'admin');

    gymNoAccess = await createTestGym('Members No Access Gym');
    // TEST_USER_ID has no membership in gymNoAccess
  });

  it('returns 401 without an Authorization header', async () => {
    const res = await request.get('/members').set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when user has no membership in the requested gym', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymNoAccess);
    expect(res.status).toBe(403);
  });
});

// ─── Tenant isolation ─────────────────────────────────────────────────────────

describe('Tenant isolation', () => {
  let gymA: string;
  let gymB: string;
  let memberBId: number;

  beforeAll(async () => {
    gymA = await createTestGym('Members Tenant Gym A');
    await createTestMembership(gymA, 'admin');
    gymB = await createTestGym('Members Tenant Gym B');
    memberBId = await createMember(gymB);
  });

  it('returns 403 when the user has no membership in the requested gym', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);
    expect(res.status).toBe(403);
  });

  it('returns 404 when accessing a gym B member with gym A credentials', async () => {
    const res = await request
      .get(`/members/${memberBId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(404);
  });

  it('does not include gym B members in the gym A list', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).not.toContain(memberBId);
  });
});

// ─── GET /members — happy path and computed fields ────────────────────────────

describe('GET /members', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members List Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 200 with an array', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('includes account_status, enrollment_status and payment_status fields in each row', async () => {
    await createMember(gymId);
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const member of res.body) {
      expect(member).toHaveProperty('account_status');
      expect(member).toHaveProperty('enrollment_status');
      expect(member).toHaveProperty('payment_status');
    }
  });

  it('does not include soft-deleted members', async () => {
    const memberId = await createMember(gymId);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [memberId]);
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).not.toContain(memberId);
  });
});

describe('GET /members — access_rights filter (#2551)', () => {
  let gymId: string;
  let grantedId: number;
  let revokedId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Access Filter Gym');
    await createTestMembership(gymId, 'admin');
    grantedId = await createMember(gymId);
    revokedId = await createMember(gymId);
    await db.query("UPDATE members SET access_rights = 'revoked' WHERE id = ?", [revokedId]);
  });

  it('returns only members with the selected access rights', async () => {
    const res = await request.get('/members?access_rights=revoked')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(revokedId);
    expect(ids).not.toContain(grantedId);
  });

  it('combines with the other filters (AND)', async () => {
    const res = await request.get('/members?access_rights=granted&welcomed=true')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.map((m: any) => m.id)).not.toContain(revokedId);
  });

  it('rejects an unknown value', async () => {
    const res = await request.get('/members?access_rights=bogus')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });
});

// ─── account_status derivation ────────────────────────────────────────────────

describe('account_status derivation', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Account Status Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns account_status "active" when clerk_user_id is set', async () => {
    const memberId = await createMember(gymId, { clerk_user_id: 'user_test_active_123' });
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.account_status).toBe('active');
  });

  it('returns account_status "invited" when invitation_id is set and clerk_user_id is null', async () => {
    const memberId = await createMember(gymId, {
      clerk_user_id: null,
      invitation_id: 'inv_test_invited_456',
    });
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.account_status).toBe('invited');
  });

  it('returns account_status "not_enrolled" when both clerk_user_id and invitation_id are null', async () => {
    const memberId = await createMember(gymId, {
      clerk_user_id: null,
      invitation_id: null,
    });
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.account_status).toBe('not_enrolled');
  });
});

// ─── enrollment_status derivation ────────────────────────────────────────────

describe('enrollment_status derivation', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Enrollment Status Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns enrollment_status null when the member has no user_memberships', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.enrollment_status).toBeNull();
  });

  it('returns the most recent user_membership status for a member who has one', async () => {
    const memberId = await createMember(gymId);
    await createUserMembership(gymId, memberId, 'active');
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.enrollment_status).toBe('active');
  });

  it('returns the most recent user_membership status when the member has multiple memberships', async () => {
    const memberId = await createMember(gymId);
    // Insert an older membership first
    await createUserMembership(gymId, memberId, 'expired');
    // Small delay to ensure different created_at ordering
    await new Promise((r) => setTimeout(r, 10));
    // Insert a more recent membership
    await createUserMembership(gymId, memberId, 'cancelled');
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === memberId);
    expect(member).toBeDefined();
    expect(member.enrollment_status).toBe('cancelled');
  });
});

describe('Members — search (#326)', () => {
  let gymId: string;
  let otherGymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Search Test Gym');
    await createTestMembership(gymId, 'admin');

    // Insert members with distinct names/emails for search
    await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES
       (?, 'Alice Wonderland', 'alice@example.com'),
       (?, 'Bob Builder', 'bob@example.com'),
       (?, 'Charlie Brown', 'charlie@example.com')`,
      [gymId, gymId, gymId],
    );

    // A second gym for tenant isolation check
    otherGymId = await createTestGym('Other Gym');
    await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES (?, 'Alice Other', 'alice-other@example.com')`,
      [otherGymId],
    );
  });

  it('returns all members when q is absent', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThanOrEqual(3);
  });

  it('filters by name with q param (case-insensitive)', async () => {
    const res = await request
      .get('/members?q=alice')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].name).toBe('Alice Wonderland');
  });

  it('filters by email with q param', async () => {
    const res = await request
      .get('/members?q=bob%40example')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.every((m: any) => m.name === 'Bob Builder')).toBe(true);
  });

  it('returns max 20 results when q is present', async () => {
    // Insert 25 members named "Searchable X"
    const values = Array.from({ length: 25 }, (_, i) =>
      `(?, 'Searchable ${i}', 'searchable${i}-${Date.now()}@example.com')`,
    ).join(',');
    await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES ${values}`,
      Array.from({ length: 25 }, () => gymId),
    );
    const res = await request
      .get('/members?q=Searchable')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeLessThanOrEqual(20);
  });

  it('tenant isolation — q search does not return other gym members', async () => {
    const res = await request
      .get('/members?q=alice')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.every((m: any) => m.gym_id === gymId)).toBe(true);
    expect(res.body.some((m: any) => m.email === 'alice-other@example.com')).toBe(false);
  });

  it('returns empty array when no match', async () => {
    const res = await request
      .get('/members?q=zzznomatch999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('unauthenticated request returns 401', async () => {
    const res = await request
      .get('/members?q=alice')
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

// ─── nif_nie_passport filter (#515) ──────────────────────────────────────────

describe('Members — nif_nie_passport filter (#515)', () => {
  let gymId: string;
  let otherGymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Document Filter Test Gym');
    await createTestMembership(gymId, 'admin');

    await db.query(
      `INSERT INTO members (gym_id, name, email, nif_nie_passport) VALUES
       (?, 'Nia Fuentes', 'nia@example.com', '12345678Z'),
       (?, 'Nora Estrada', 'nora@example.com', 'X1234567L'),
       (?, 'Pablo Ibarra', 'pablo@example.com', 'AB0012345'),
       (?, 'No Document', 'nodoc@example.com', NULL)`,
      [gymId, gymId, gymId, gymId],
    );

    otherGymId = await createTestGym('Other Document Gym');
    await db.query(
      `INSERT INTO members (gym_id, name, email, nif_nie_passport) VALUES (?, 'Other Gym Member', 'other-doc@example.com', '12345678Z')`,
      [otherGymId],
    );
  });

  it('returns all members when the filter is absent', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThanOrEqual(4);
  });

  it('performs a partial, case-insensitive match', async () => {
    const res = await request
      .get('/members?nif_nie_passport=12345678z')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].nif_nie_passport).toBe('12345678Z');
  });

  it('matches a fragment of the document without requiring the full value', async () => {
    const res = await request
      .get('/members?nif_nie_passport=1234')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const names = res.body.map((m: any) => m.name);
    expect(names).toContain('Nia Fuentes');
    expect(names).toContain('Nora Estrada');
  });

  it('preserves leading zeros in the search term', async () => {
    const res = await request
      .get('/members?nif_nie_passport=0012')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].name).toBe('Pablo Ibarra');
  });

  it('does not require a valid NIF/NIE control letter or full length', async () => {
    const res = await request
      .get('/members?nif_nie_passport=X123')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.some((m: any) => m.name === 'Nora Estrada')).toBe(true);
  });

  it('returns empty array when no document matches', async () => {
    const res = await request
      .get('/members?nif_nie_passport=zzznomatch999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('tenant isolation — does not return other gym members', async () => {
    const res = await request
      .get('/members?nif_nie_passport=12345678Z')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.every((m: any) => m.gym_id === gymId)).toBe(true);
    expect(res.body.some((m: any) => m.email === 'other-doc@example.com')).toBe(false);
  });

  it('combines with other active filters', async () => {
    const res = await request
      .get('/members?nif_nie_passport=1234&q=Nia')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].name).toBe('Nia Fuentes');
  });

  it('unauthenticated request returns 401', async () => {
    const res = await request
      .get('/members?nif_nie_passport=1234')
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

// ─── DELETE /members/:id — soft-delete and recycle-bin integration ────────────

describe('DELETE /members/:id', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Delete Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 204 and soft-deletes the member', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .delete(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(204);

    const { rows } = await db.query<{ deleted_at: string | null }>(
      'SELECT deleted_at FROM members WHERE id = ?',
      [memberId],
    );
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('sets deleted_by on the member row', async () => {
    const memberId = await createMember(gymId);
    await request
      .delete(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    const { rows } = await db.query<{ deleted_by: string | null }>(
      'SELECT deleted_by FROM members WHERE id = ?',
      [memberId],
    );
    // actorName may be null in test (no real Clerk user), so we just verify the column exists
    expect(rows[0]).toHaveProperty('deleted_by');
  });

  it('deleted member no longer appears in GET /members', async () => {
    const memberId = await createMember(gymId);
    await request
      .delete(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).not.toContain(memberId);
  });

  it('returns 404 when deleting an already-deleted member', async () => {
    const memberId = await createMember(gymId);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [memberId]);
    const res = await request
      .delete(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── enrollment_status filter (#346) ─────────────────────────────────────────

describe('enrollment_status filter (#346)', () => {
  let gymId: string;
  let activeMemberId: number;
  let pausedMemberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Enrollment Filter Gym');
    await createTestMembership(gymId, 'admin');
    activeMemberId = await createMember(gymId);
    pausedMemberId = await createMember(gymId);
    await createUserMembership(gymId, activeMemberId, 'active');
    await createUserMembership(gymId, pausedMemberId, 'paused');
  });

  it('returns only active-enrollment members when filtered', async () => {
    const res = await request
      .get('/members?enrollment_status=active')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(activeMemberId);
    expect(ids).not.toContain(pausedMemberId);
    for (const m of res.body) expect(m.enrollment_status).toBe('active');
  });

  it('returns only paused-enrollment members when filtered', async () => {
    const res = await request
      .get('/members?enrollment_status=paused')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(pausedMemberId);
    expect(ids).not.toContain(activeMemberId);
  });

  it('returns empty array when no members match the filter', async () => {
    const res = await request
      .get('/members?enrollment_status=expired')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).not.toContain(activeMemberId);
    expect(ids).not.toContain(pausedMemberId);
  });
});

// ─── payment_status filter (#346) ────────────────────────────────────────────

async function getChargeTypeId(): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM charge_types WHERE code = ? LIMIT 1',
    ['membership_fee'],
  );
  return rows[0].id;
}

async function createUserMembershipForPayment(gymId: string, memberId: number): Promise<number> {
  const { insertId } = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, status, starts_at) VALUES (?, ?, 'active', CURDATE())`,
    [gymId, memberId],
  );
  await snapshotTestAssignment(Number(insertId));
  return insertId as number;
}

async function insertPaymentRequest(
  gymId: string,
  userMembershipId: number,
  memberId: number,
  chargeTypeId: number,
  status: string,
): Promise<void> {
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
        status, provider, provider_order, page_token, page_token_expires, initiated_by, source)
     VALUES (?, ?, ?, '10.00', 'EUR', ?,
             ?, 'monei', UUID(), UUID(), DATE_ADD(NOW(), INTERVAL 10 MINUTE), 'test', 'admin')`,
    [gymId, userMembershipId, memberId, chargeTypeId, status],
  );
  // #2574: the Payment Status is read from the Member's Billing Events.
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, created_by, amount)
     VALUES (?, ?, 'product_purchase', 'admin', 'test', '10.00')`,
    [gymId, memberId],
  );
  await db.query(
    `UPDATE payment_requests SET billing_event_id = ? WHERE gym_id = ? AND member_id = ? AND billing_event_id IS NULL`,
    [eventId, gymId, memberId],
  );
}

describe('payment_status derived from Billing Events (#2574)', () => {
  let gymId: string;

  async function addEvent(memberId: number, attemptStatus: string, providerStatus: string | null, createdAt: string) {
    const { insertId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, created_by, amount, created_at)
       VALUES (?, ?, 'product_purchase', 'admin', 'test', '10.00', ?)`,
      [gymId, memberId, createdAt],
    );
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, billing_event_id, status, provider_status, provider,
          provider_order, page_token, page_token_expires, initiated_by, source, created_at)
       VALUES (?, ?, '10.00', 'EUR', ?, ?, ?, 'monei', UUID(), UUID(),
               DATE_ADD(NOW(), INTERVAL 10 MINUTE), 'test', 'admin', ?)`,
      [gymId, memberId, insertId, attemptStatus, providerStatus, createdAt],
    );
    return insertId as number;
  }

  async function statusOf(memberId: number): Promise<string | null> {
    const res = await request.get('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    return res.body.find((m: any) => m.id === memberId).payment_status;
  }

  beforeAll(async () => {
    gymId = await createTestGym('Members Derived Payment Status Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('the most recent unsuccessful event decides; older ones do not override it', async () => {
    const m = await createMember(gymId);
    await addEvent(m, 'completed', 'SUCCEEDED', '2026-01-01 10:00:00');
    await addEvent(m, 'failed', 'FAILED', '2026-02-01 10:00:00');
    await addEvent(m, 'expired', 'EXPIRED', '2026-03-01 10:00:00');
    expect(await statusOf(m)).toBe('expired');
  });

  it('is completed once every event is settled', async () => {
    const m = await createMember(gymId);
    const failed = await addEvent(m, 'failed', 'FAILED', '2026-01-01 10:00:00');
    expect(await statusOf(m)).toBe('failed');
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, billing_event_id, status, provider_status, provider,
          provider_order, page_token, page_token_expires, initiated_by, source, created_at)
       VALUES (?, ?, '10.00', 'EUR', ?, 'completed', 'SUCCEEDED', 'monei', UUID(), UUID(),
               DATE_ADD(NOW(), INTERVAL 10 MINUTE), 'test', 'admin', '2026-01-02 10:00:00')`,
      [gymId, m, failed],
    );
    expect(await statusOf(m)).toBe('completed');
  });
});

describe('payment_status (#346)', () => {
  let gymId: string;
  let completedMemberId: number;
  let pendingMemberId: number;
  let noPaymentMemberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Payment Status Gym');
    await createTestMembership(gymId, 'admin');

    completedMemberId = await createMember(gymId);
    pendingMemberId   = await createMember(gymId);
    noPaymentMemberId = await createMember(gymId);

    const chargeTypeId = await getChargeTypeId();
    const completedUmId = await createUserMembershipForPayment(gymId, completedMemberId);
    const pendingUmId   = await createUserMembershipForPayment(gymId, pendingMemberId);

    await insertPaymentRequest(gymId, completedUmId, completedMemberId, chargeTypeId, 'completed');
    await insertPaymentRequest(gymId, pendingUmId,   pendingMemberId,   chargeTypeId, 'pending');
  });

  it('returns payment_status null when member has no Billing Events', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === noPaymentMemberId);
    expect(member).toBeDefined();
    expect(member.payment_status).toBeNull();
  });

  it('returns the most recent payment_status when member has payments', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const member = res.body.find((m: any) => m.id === completedMemberId);
    expect(member).toBeDefined();
    expect(member.payment_status).toBe('completed');
  });

  it('filters by payment_status=completed', async () => {
    const res = await request
      .get('/members?payment_status=completed')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(completedMemberId);
    expect(ids).not.toContain(pendingMemberId);
    expect(ids).not.toContain(noPaymentMemberId);
  });

  it('filters by payment_status=pending', async () => {
    const res = await request
      .get('/members?payment_status=pending')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(pendingMemberId);
    expect(ids).not.toContain(completedMemberId);
  });

  it('combined enrollment + payment filter returns intersection', async () => {
    // completedMemberId has a user_membership (active) and payment_status=completed
    const res = await request
      .get('/members?enrollment_status=active&payment_status=completed')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(completedMemberId);
    expect(ids).not.toContain(pendingMemberId);
    expect(ids).not.toContain(noPaymentMemberId);
  });
});

// ─── GET /:id — audit fields (#346) ──────────────────────────────────────────

describe('GET /members/:id — audit fields (#346)', () => {
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Detail Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);
  });

  it('returns 200 with the member record', async () => {
    const res = await request
      .get(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(memberId);
  });

  it('includes the plain-text created_by and modified_by fields', async () => {
    const res = await request
      .get(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('created_by');
    expect(res.body).toHaveProperty('modified_by');
    expect(res.body).not.toHaveProperty('created_by_name');
  });

  it('returns 404 for a member from another gym', async () => {
    const otherGym = await createTestGym('Members Detail Other Gym');
    await createTestMembership(otherGym, 'admin');
    const otherMemberId = await createMember(otherGym);
    const res = await request
      .get(`/members/${otherMemberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── PUT /:id — profile fields (#346) ────────────────────────────────────────

describe('PUT /members/:id — profile fields (#346)', () => {
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Profile Update Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);
  });

  it('updates profile fields and returns the updated member', async () => {
    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        name: 'Updated Name',
        phone: '+34600000001',
        date_of_birth: '1990-05-15',
        gender: 'female',
        address: '123 Main St, Barcelona',
        emergency_contact: 'Contact Person +34600000002',
        notes: 'Internal note for this member',
      });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Updated Name');
    expect(res.body.phone).toBe('+34600000001');
    expect(res.body.date_of_birth).toMatch(/1990-05-15/);
    expect(res.body.gender).toBe('female');
    expect(res.body.address).toBe('123 Main St, Barcelona');
    expect(res.body.emergency_contact).toBe('Contact Person +34600000002');
    expect(res.body.notes).toBe('Internal note for this member');
  });

  it('sets modified_at on update', async () => {
    await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Modified Name' });

    const { rows } = await db.query<{ modified_at: string | null }>(
      'SELECT modified_at FROM members WHERE id = ?',
      [memberId],
    );
    expect(rows[0].modified_at).not.toBeNull();
  });

  it('does not update email', async () => {
    const { rows: before } = await db.query<{ email: string }>(
      'SELECT email FROM members WHERE id = ?',
      [memberId],
    );
    const originalEmail = before[0].email;

    await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Name Only', email: 'newemail@test.com' });

    const { rows: after } = await db.query<{ email: string }>(
      'SELECT email FROM members WHERE id = ?',
      [memberId],
    );
    expect(after[0].email).toBe(originalEmail);
  });

  it('returns 404 for a non-existent member', async () => {
    const res = await request
      .put('/members/999999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Ghost' });
    expect(res.status).toBe(404);
  });
});

// ─── nif_nie_passport (#513) ──────────────────────────────────────────────────

describe('POST /members — nif_nie_passport', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Document Create Gym');
    await createTestMembership(gymId, 'admin');
    // A single center lets resolveMemberCenters fall back to it automatically.
    await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  });

  it('creates a member with a valid NIF and it round-trips through GET', async () => {
    const email = `doc-nif-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Nif Member', email, nif_nie_passport: '12345678Z' });
    expect(res.status).toBe(201);
    expect(res.body.nif_nie_passport).toBe('12345678Z');

    const getRes = await request
      .get(`/members/${res.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(getRes.status).toBe(200);
    expect(getRes.body.nif_nie_passport).toBe('12345678Z');
  });

  // #2363: a Member is created with no Fare / Membership Plan, and the column is gone.
  it('ignores a fare_id in the body and reports no fare on the row', async () => {
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'No Fare Member', email: `no-fare-${Date.now()}@test.com`, fare_id: 1 });
    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty('membership_plan_id');
    const { rows } = await db.query(
      `SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND COLUMN_NAME = 'membership_plan_id'`);
    expect(rows).toHaveLength(0);
    const list = await request.get('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.body[0]).not.toHaveProperty('fare_name');
  });

  it('creates a member with a valid NIE and normalizes to uppercase', async () => {
    const email = `doc-nie-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Nie Member', email, nif_nie_passport: 'x1234567l' });
    expect(res.status).toBe(201);
    expect(res.body.nif_nie_passport).toBe('X1234567L');
  });

  it('creates a member with a valid passport value', async () => {
    const email = `doc-passport-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Passport Member', email, nif_nie_passport: 'AB1234567' });
    expect(res.status).toBe(201);
    expect(res.body.nif_nie_passport).toBe('AB1234567');
  });

  it('creates a member with no document value (null)', async () => {
    const email = `doc-none-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc None Member', email });
    expect(res.status).toBe(201);
    expect(res.body.nif_nie_passport).toBeNull();
  });

  it('returns 400 with a structured error for an NIF with a bad control letter and does not persist it', async () => {
    const email = `doc-bad-nif-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Bad Nif Member', email, nif_nie_passport: '12345678A' });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');

    const { rows } = await db.query('SELECT id FROM members WHERE email = ?', [email]);
    expect(rows.length).toBe(0);
  });

  it('returns 400 for a whitespace-only document value', async () => {
    const email = `doc-ws-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Whitespace Member', email, nif_nie_passport: '   ' });
    expect(res.status).toBe(400);
  });
});

describe('POST /members — default center ignores inactive centers', () => {
  let gymId: string;
  let activeCenter: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Inactive Center Gym');
    await createTestMembership(gymId, 'admin');
    const { insertId } = await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
    activeCenter = insertId as number;
    await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Closed Center', 'inactive')`, [gymId]);
  });

  it('assigns the sole active center when the gym also has an inactive one', async () => {
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Inactive Center Member', email: `inactive-center-${Date.now()}@test.com` });
    expect(res.status).toBe(201);

    const { rows } = await db.query<{ center_id: number }>(
      'SELECT center_id FROM member_centers WHERE member_id = ? AND gym_id = ? AND is_default = 1',
      [res.body.id, gymId],
    );
    expect(rows.map((r) => r.center_id)).toEqual([activeCenter]);
  });
});

describe('PUT /members/:id — nif_nie_passport', () => {
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Members Document Update Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);
  });

  it('sets a valid NIF on update', async () => {
    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Update Member', nif_nie_passport: '12345678Z' });
    expect(res.status).toBe(200);
    expect(res.body.nif_nie_passport).toBe('12345678Z');
  });

  it('rejects an update with an invalid NIE control letter and leaves the stored value unchanged', async () => {
    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Update Member', nif_nie_passport: 'X1234567A' });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');

    const { rows } = await db.query<{ nif_nie_passport: string | null }>(
      'SELECT nif_nie_passport FROM members WHERE id = ?',
      [memberId],
    );
    expect(rows[0].nif_nie_passport).toBe('12345678Z');
  });

  it('rejects an unsupported-character passport-shaped value', async () => {
    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Update Member', nif_nie_passport: 'AB-123 456!' });
    expect(res.status).toBe(400);
  });

  it('clears the document value when an empty string is sent', async () => {
    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Update Member', nif_nie_passport: '' });
    expect(res.status).toBe(200);
    expect(res.body.nif_nie_passport).toBeNull();
  });

  it('does not affect other members when updating this field', async () => {
    const otherMemberId = await createMember(gymId);
    await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Doc Update Member', nif_nie_passport: 'AB1234567' });

    const { rows } = await db.query<{ nif_nie_passport: string | null }>(
      'SELECT nif_nie_passport FROM members WHERE id = ?',
      [otherMemberId],
    );
    expect(rows[0].nif_nie_passport).toBeNull();
  });
});

// ─── is_new_member (#927) ─────────────────────────────────────────────────────
//
// The Member's own `New Member` status: calculated on every read from their
// Membership history, never stored, and never editable. The window arithmetic
// is unit-tested in new-member-eligibility.test.ts; here: that both reads
// report it, that they agree (§5), and that the four examples in §3 come out
// the way the ticket draws them.

describe('GET /members — is_new_member (#927)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members New Member Gym');
    await createTestMembership(gymId, 'admin');
  });

  const list = () => request
    .get('/members')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

  const detail = (memberId: number) => request
    .get(`/members/${memberId}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

  /** A terminal assignment that stopped covering the Member `monthsAgo` ago. */
  async function createLapsedMembership(memberId: number, monthsAgo: number): Promise<void> {
    const { insertId } = await testAssignmentWrite(
      `INSERT INTO user_memberships (gym_id, member_id, status, starts_at, ends_at)
       VALUES (?, ?, 'expired', CURDATE() - INTERVAL 36 MONTH, CURDATE() - INTERVAL ? MONTH)`,
      [gymId, memberId, monthsAgo],
    );
    // Created long ago too, so nothing dates it by a successor.
    await testAssignmentWrite(
      'UPDATE user_memberships SET created_at = CURDATE() - INTERVAL 36 MONTH WHERE id = ?',
      [insertId],
    );
    await snapshotTestAssignment(Number(insertId));
  }

  it('is true for a Member who never had a Membership Plan', async () => {
    const memberId = await createMember(gymId);
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.find((m: any) => m.id === memberId).is_new_member).toBe(true);
  });

  it('is false for a Member who currently holds a Membership Plan', async () => {
    const memberId = await createMember(gymId);
    await createUserMembership(gymId, memberId, 'active');
    const res = await list();
    expect(res.body.find((m: any) => m.id === memberId).is_new_member).toBe(false);
  });

  it('is false for a Member whose plan ended inside the window', async () => {
    const memberId = await createMember(gymId);
    await createLapsedMembership(memberId, 3);
    const res = await list();
    expect(res.body.find((m: any) => m.id === memberId).is_new_member).toBe(false);
  });

  it('is true again for a Member whose plan ended before the window', async () => {
    const memberId = await createMember(gymId);
    await createLapsedMembership(memberId, 18);
    const res = await list();
    expect(res.body.find((m: any) => m.id === memberId).is_new_member).toBe(true);
  });

  it('reports the same value from GET /members/:id (§5)', async () => {
    const newMemberId = await createMember(gymId);
    const enrolledId = await createMember(gymId);
    await createUserMembership(gymId, enrolledId, 'active');

    const rows = (await list()).body;
    for (const id of [newMemberId, enrolledId]) {
      const one = await detail(id);
      expect(one.status).toBe(200);
      expect(one.body.is_new_member).toBe(rows.find((m: any) => m.id === id).is_new_member);
    }
    expect((await detail(newMemberId)).body.is_new_member).toBe(true);
    expect((await detail(enrolledId)).body.is_new_member).toBe(false);
  });

  it('answers per Member rather than once for the page', async () => {
    const newMemberId = await createMember(gymId);
    const enrolledId = await createMember(gymId);
    await createUserMembership(gymId, enrolledId, 'paused');

    const byId = new Map<number, boolean>(
      (await list()).body.map((m: any) => [m.id, m.is_new_member]),
    );
    expect(byId.get(newMemberId)).toBe(true);
    expect(byId.get(enrolledId)).toBe(false);
  });

  it('is not writable — PUT /members/:id leaves it calculated', async () => {
    const memberId = await createMember(gymId);
    await createUserMembership(gymId, memberId, 'active');

    const res = await request
      .put(`/members/${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Test Member', is_new_member: true, new_member: true });
    expect(res.status).toBe(200);
    expect((await detail(memberId)).body.is_new_member).toBe(false);
  });

  it('ignores another gym\'s assignments', async () => {
    // The status is derived from the Member's own gym-scoped history; a row in
    // another gym must not reach it (and cannot, since the loader filters on
    // gym_id — this is the regression test for that filter).
    const otherGym = await createTestGym('Members New Member Other Gym');
    const memberId = await createMember(gymId);
    const { insertId } = await testAssignmentWrite(
      `INSERT INTO user_memberships (gym_id, member_id, status, starts_at)
       VALUES (?, ?, 'active', CURDATE())`,
      [otherGym, memberId],
    );
    await snapshotTestAssignment(Number(insertId));
    const res = await list();
    expect(res.body.find((m: any) => m.id === memberId).is_new_member).toBe(true);
  });
});

// #4026: the Add Member form carries the whole Profile, so one POST creates it.
describe('POST /members — full profile in one step (#4026)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Members Full Profile Create Gym');
    await createTestMembership(gymId, 'admin');
    await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  });

  it('stores every Profile field and the Welcomed date sent with the creation', async () => {
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        name: 'Full Profile Member',
        email: `full-profile-${Date.now()}@test.com`,
        phone: '600111222',
        date_of_birth: '1990-05-04',
        gender: 'Woman',
        address: 'Carrer Major 1',
        emergency_contact: 'Anna 600333444',
        notes: 'Prefers mornings',
        welcomed: true,
      });
    expect(res.status).toBe(201);

    const got = await request
      .get(`/members/${res.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      phone: '600111222',
      gender: 'Woman',
      address: 'Carrer Major 1',
      emergency_contact: 'Anna 600333444',
      notes: 'Prefers mornings',
    });
    expect(String(got.body.date_of_birth).slice(0, 10)).toBe('1990-05-04');
    expect(got.body.welcomed_at).not.toBeNull();
  });

  it('leaves the optional fields and Welcomed empty when they are not sent', async () => {
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Minimal Member', email: `minimal-${Date.now()}@test.com` });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ date_of_birth: null, gender: null, address: null, notes: null, welcomed_at: null });
  });

  it('refuses a Welcomed value that is not a boolean and creates nothing', async () => {
    const email = `bad-welcomed-${Date.now()}@test.com`;
    const res = await request
      .post('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Welcomed', email, welcomed: 'yes' });
    expect(res.status).toBe(400);
    const { rows } = await db.query('SELECT id FROM members WHERE email = ?', [email]);
    expect(rows).toHaveLength(0);
  });
});

// #4710: the Admin forms mark and check `STAFF_MEMBER_REQUIRED_FIELDS` (held equal in
// member-required-fields.unit.test.ts); here the API shows it enforces exactly those.
describe('Member fields staff must fill in (#4710)', () => {
  let gymId: string;
  const full = () => ({
    first_name: 'Rita', last_name: 'Pons', email: `required-${Date.now()}-${Math.random()}@test.com`, phone: '600111222',
    date_of_birth: '1990-05-04', gender: 'Woman', address: 'Carrer Major 1', emergency_contact: 'Anna 600333444',
    nif_nie_passport: '12345678Z', notes: 'Mornings',
  });
  const send = (method: 'post' | 'put', path: string, body: Record<string, unknown>) =>
    request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

  beforeAll(async () => {
    gymId = await createTestGym('Members Required Fields Gym');
    await createTestMembership(gymId, 'admin');
    await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  });

  it('POST refuses exactly the listed fields when they are left empty', async () => {
    const refused: string[] = [];
    for (const field of Object.keys(full())) {
      const res = await send('post', '/members', { ...full(), nif_nie_passport: null, [field]: null });
      if (res.status === 400) refused.push(field);
      else expect(res.status, field).toBe(201);
    }
    expect(refused.sort()).toEqual([...STAFF_MEMBER_REQUIRED_FIELDS].sort());
  });

  it('PUT refuses exactly the listed fields it writes (never the Email) and clears an Emergency contact', async () => {
    const created = await send('post', '/members', full());
    expect(created.status).toBe(201);
    const { email: _email, ...editable } = full();
    const refused: string[] = [];
    for (const field of Object.keys(editable)) {
      const res = await send('put', `/members/${created.body.id}`, { ...editable, [field]: null });
      if (res.status === 400) refused.push(field);
      else expect(res.status, field).toBe(200);
      if (field === 'emergency_contact') expect(res.body.emergency_contact).toBeNull();
    }
    expect(refused).toEqual(STAFF_MEMBER_REQUIRED_FIELDS.filter((f) => f !== 'email'));
  });
});
