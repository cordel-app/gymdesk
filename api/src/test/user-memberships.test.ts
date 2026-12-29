// Tests for user-memberships.ts router

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  activateAssignment,
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, ensureTestProductSet, seedScheduledEvent, clearScheduledEvents, legacyAssignmentQuery, legacyChildQuery,
  createTestDraftAssignment, activateTestAssignment, snapshotTestAssignment } from './helpers';
import { testAssignmentWrite } from './assignmentFixture';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ─── Shared setup helpers ─────────────────────────────────────────────────────

// #634 §2: only an Active + Public Membership Plan is assignable, so that is
// what this fixture creates by default. The two overrides exist for the tests
// that check the gate itself.
async function createPlan(
  gymId: string,
  memberLimit: '1' | '2' | 'family' = '1',
  overrides: { lifecycle_status?: string; enrollment_status?: string } = {},
): Promise<number> {
  const name = `UM-Plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, ?, ?, ?)`,
    [
      gymId, name,
      overrides.lifecycle_status ?? 'active',
      overrides.enrollment_status ?? 'public',
      memberLimit,
    ],
  );
  return insertId;
}

async function createMember(gymId: string, name = 'UM Test Member'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)`,
    [gymId, name, `um-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`],
  );
  return insertId;
}

// Direct-insert fixture: creates a user_memberships row plus its owner row in
// user_membership_members, mirroring what POST /user-memberships does — used
// whenever a test needs an existing Membership without exercising POST itself.
// The status union is the stored CHECK's four values: #786 (migration 198)
// retired #511's 'draft' and 'awaiting_payment', so a fixture cannot seed them.
async function createUserMembershipDirect(
  gymId: string,
  memberId: number,
  planId: number,
  status: 'active' | 'paused' | 'cancelled' | 'expired' = 'active',
): Promise<number> {
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, ?, CURDATE(), 29.99)`,
    [gymId, memberId, planId, status],
  );
  await legacyChildQuery(
    'INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)',
    [gymId, insertId, memberId],
  );
  return insertId;
}

// recordAudit() is fire-and-forget (not awaited by the router), so poll briefly
// rather than assuming the row exists the instant the HTTP response returns
// (mirrors the identical helper in centers.test.ts).
async function waitForAuditLog(
  gymId: string,
  entityType: string,
  entityId: number,
  action: string,
  timeoutMs = 2000,
): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await db.query(
      `SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = ? AND entity_id = ? AND action = ?
       ORDER BY id DESC LIMIT 1`,
      [gymId, entityType, String(entityId), action],
    );
    if (rows.length > 0) return rows[0] as Record<string, unknown>;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

// Latest billing_events 'status_changed' row for a membership — recordStatusChange
// runs inside the same transaction as the status flip, so (unlike audit_logs) this
// is available synchronously once the HTTP response has been returned.
async function latestStatusChangeEvent(gymId: string, userMembershipId: number): Promise<any | null> {
  const rows = await statusChangeRows(gymId, userMembershipId);
  return rows[rows.length - 1] ?? null;
}

/** #1325 PR 3 (A4): a status transition is an audit row, not a ledger row. */
async function statusChangeRows(gymId: string, umId: number): Promise<Array<{ previous_status: string | null; new_status: string }>> {
  const { rows } = await db.query<any>(
    `SELECT previous_values, new_values FROM audit_logs
      WHERE gym_id = ? AND entity_type = 'user_membership' AND entity_id = ? AND action = 'status_change'
      ORDER BY id ASC`,
    [gymId, String(umId)],
  );
  const parse = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v) ?? {};
  return rows.map((r: any) => ({ previous_status: parse(r.previous_values).status ?? null, new_status: parse(r.new_values).status }));
}


// ─── Helpers for expanded detail + Billing Events (#511 stage 3) ──────────────

async function setBillingPolicy(gymId: string, planId: number, interval: number, unit: string): Promise<void> {
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, ?, ?)`,
    [gymId, planId, interval, unit],
  );
}

// `only_applicable_for_new_members` is explicit (off unless a case asks for
// it) because the column defaults to 1 in the schema (#633, migration 163) and,
// since #634 §3, that flag refuses the apply for a Member who held another
// Membership Plan in the trailing 12 months — which every Member reaching
// Assign New Plan from a live assignment has.
async function createPromotion(
  gymId: string,
  planId: number,
  name: string,
  stackable = false,
  newMembersOnly = false,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                            only_applicable_for_new_members)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', ?, ?)`,
    [gymId, name, stackable ? 1 : 0, newMembersOnly ? 1 : 0],
  );
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId],
  );
  return insertId;
}

// #635 stage 5: the Promotion's Membership Fee Benefit, one row of its own
// (migration 179) instead of a `promotion_period_benefits` row keyed to the
// `membership_fee` charge type.
async function setPromotionMembershipFeeBenefit(
  gymId: string,
  promoId: number,
  action: string,
  value: number | null,
  durationMonths: number | null,
): Promise<void> {
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits
       (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, ?, 1, ?, ?)`,
    [gymId, promoId, durationMonths, action, value],
  );
}

async function applyPromotionViaApi(gymId: string, umId: number, promotionId: number) {
  return request
    .post(`/user-memberships/${umId}/promotions`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ promotion_id: promotionId });
}

async function createActivityType(gymId: string, name = 'UM Yoga'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name) VALUES (?, ?)`,
    [gymId, name],
  );
  return insertId;
}

async function createCenter(gymId: string): Promise<number> {
  const { insertId } = await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, ?)`, [gymId, `UM-Center-${Date.now()}`]);
  return insertId;
}

async function createCalendarEvent(gymId: string, centerId: number, activityTypeId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status)
     VALUES (?, ?, 'UM Test Session', ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 23 HOUR), 'scheduled')`,
    [gymId, centerId, activityTypeId],
  );
  return insertId;
}

async function createUsageBooking(gymId: string, centerId: number, memberId: number, eventId: number): Promise<void> {
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at)
     VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP())`,
    [gymId, centerId, memberId, eventId],
  );
}

// Direct-insert fixture carrying an explicit base_price/starts_at/ends_at —
// createUserMembershipDirect above always uses CURDATE()/29.99, which isn't
// controllable enough for deterministic Billing Events range assertions.
async function createUserMembershipWithPrice(
  gymId: string, memberId: number, planId: number,
  status: 'active' | 'paused' | 'cancelled' | 'expired',
  basePrice: number, startsAt: string, endsAt: string | null = null,
): Promise<number> {
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, ends_at, base_price)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [gymId, memberId, planId, status, startsAt, endsAt, basePrice],
  );
  await legacyChildQuery(
    'INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)',
    [gymId, insertId, memberId],
  );
  return insertId;
}

async function insertBillingEvent(
  gymId: string, umId: number, memberId: number, eventType: string, amount: number, createdAt: string,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, source, amount, created_at)
     VALUES (?, ?, ?, ?, 'system', ?, ?)`,
    [gymId, await ensureTestProductSet(gymId, memberId, umId), memberId, eventType, amount, createdAt],
  );
  return insertId;
}

// ─── Auth and access guards ───────────────────────────────────────────────────

describe('Auth and access guards', () => {
  let gymId: string;
  let gymNoAccess: string;
  let gymReadOnly: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Auth Gym');
    await createTestMembership(gymId, 'admin');

    // trainer_performance has NONE on PAYMENTS -> the app.ts-level
    // requireModuleAccess('PAYMENTS') guard returns 403 for every route.
    gymNoAccess = await createTestGym('UM No Access Gym');
    await createTestMembership(gymNoAccess, 'trainer_performance');

    // accountant has R on PAYMENTS -> can GET, but requireModuleWrite('PAYMENTS')
    // blocks POST/PUT/members-write routes.
    gymReadOnly = await createTestGym('UM Read Only Gym');
    await createTestMembership(gymReadOnly, 'accountant');
  });

  it('returns 401 without an Authorization header', async () => {
    const res = await request.get('/user-memberships').set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when role has NONE access to PAYMENTS (trainer_performance)', async () => {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymNoAccess);
    expect(res.status).toBe(403);
  });

  it('allows a read-only role (accountant) to GET the list', async () => {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymReadOnly);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('returns 403 when a read-only role (accountant) attempts POST', async () => {
    const memberId = await createMember(gymReadOnly);
    const planId = await createPlan(gymReadOnly);
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymReadOnly)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(res.status).toBe(403);
  });

  it('returns 403 when a non-admin role (front_desk) attempts DELETE (cancel)', async () => {
    const gymFD = await createTestGym('UM FrontDesk Delete Gym');
    await createTestMembership(gymFD, 'front_desk');
    const memberId = await createMember(gymFD);
    const planId = await createPlan(gymFD);
    const umId = await createUserMembershipDirect(gymFD, memberId, planId);
    const res = await request
      .delete(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymFD);
    expect(res.status).toBe(403);
  });
});

// ─── Tenant isolation ─────────────────────────────────────────────────────────

describe('Tenant isolation', () => {
  let gymA: string;
  let gymB: string;
  let memberB: number;
  let umB: number;

  beforeAll(async () => {
    gymA = await createTestGym('UM Tenant Gym A');
    await createTestMembership(gymA, 'admin');

    gymB = await createTestGym('UM Tenant Gym B');
    // A different Clerk user is admin in gym B — TEST_USER_ID has no
    // membership row here, which is what the 403 case below exercises.
    await createTestMembership(gymB, 'admin', 'other-clerk-user-id');
    memberB = await createMember(gymB);
    const planB = await createPlan(gymB, '2');
    umB = await createUserMembershipDirect(gymB, memberB, planB);
  });

  it('returns 403 when the user has no membership in the requested gym', async () => {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);
    expect(res.status).toBe(403);
  });

  it('returns 404 accessing a gym B membership with gym A credentials', async () => {
    const res = await request
      .get(`/user-memberships/${umB}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(404);
  });

  it('returns 404 listing the members of a gym B membership with gym A credentials', async () => {
    const res = await request
      .get(`/user-memberships/${umB}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(404);
  });

  it('returns 404 adding a member to a gym B membership with gym A credentials', async () => {
    const gymAMember = await createMember(gymA);
    const res = await request
      .post(`/user-memberships/${umB}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA)
      .send({ member_id: gymAMember });
    expect(res.status).toBe(404);
  });

  it('returns 404 removing a member from a gym B membership with gym A credentials', async () => {
    const res = await request
      .delete(`/user-memberships/${umB}/members/${memberB}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(404);
  });
});

// ─── POST /user-memberships ───────────────────────────────────────────────────

describe('POST /user-memberships', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Create Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('creates a membership, inserts the owner as a covered member, and returns 201', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(res.status).toBe(201);
    expect(res.body.member_id).toBe(memberId);
    // #1108 §1: assigning a plan creates it as a Draft, not an active
    // membership. Committing it is `POST /:id/activate`'s own transition.
    expect(res.body.status).toBe('in_cart');
    expect(res.body.plan_member_limit).toBe('1');

    const { rows } = await legacyChildQuery(
      'SELECT member_id, is_owner FROM user_membership_members WHERE user_membership_id = ?',
      [res.body.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].member_id).toBe(memberId);
    expect(Boolean(rows[0].is_owner)).toBe(true);
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ starts_at: '2026-01-01' });
    expect(res.status).toBe(400);
  });

  it('returns 404 when member_id does not exist', async () => {
    const planId = await createPlan(gymId);
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: 9999999, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(res.status).toBe(404);
  });

  it('returns 404 when membership_plan_id does not exist', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: 9999999, starts_at: '2026-01-01' });
    expect(res.status).toBe(404);
  });

  it('refuses to commit a second membership on the same plan while the first is live', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const first = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(first.status).toBe(201);
    await activateAssignment(gymId, first.body.id);

    // #1108 stage 1: a second *Draft* is a legal state — that is the whole point
    // of Q2's answer, since a replacement has to be configurable beside the plan
    // it replaces — so the refusal is on the commit, not on the assignment.
    const second = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-02' });
    expect(second.status).toBe(201);

    const res = await request
      .post(`/user-memberships/${second.body.id}/activate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(409);
  });

  // ── #956 — one member, one Membership Plan ──
  // This reverses #634 §6/§14 ("several plans in parallel, but only one of each
  // type", migration 172): a second plan now refuses with 409 unless the caller
  // confirms the replacement, and confirming cancels the first. The rule itself
  // and every path it guards are covered in one-active-membership-plan.test.ts;
  // this is the case this file used to assert the other way round.

  it('refuses to commit a second, different plan while the first is still live', async () => {
    const memberId = await createMember(gymId);
    const standardId = await createPlan(gymId);
    const premiumId = await createPlan(gymId);

    const first = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: standardId, starts_at: '2026-01-01' });
    expect(first.status).toBe(201);
    await activateAssignment(gymId, first.body.id);

    const second = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: premiumId, starts_at: '2026-01-15' });
    expect(second.status).toBe(201);

    // #1108 stage 1 moved #956's 409 onto the commit. Unconfirmed, it changes
    // nothing: the first plan is still live and the second is still a Draft.
    const res = await request
      .post(`/user-memberships/${second.body.id}/activate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('active_plan_exists');

    const { rows } = await db.query(
      `SELECT membership_plan_id, status FROM ${TEST_ASSIGNMENTS} um
       WHERE gym_id = ? AND member_id = ? ORDER BY id ASC`,
      [gymId, memberId],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ membership_plan_id: standardId, status: 'active' });
    expect(rows[1]).toMatchObject({ membership_plan_id: premiumId, status: 'in_cart' });
  });

  // ── #634 §2 — only Active + Public plans are assignable ──

  it('returns 400 when the plan is not active', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, '1', { lifecycle_status: 'draft' });
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/active/i);
  });

  // #3818 reverses #634 §2 for staff: Staff Only governs the Members App only.
  it('assigns an Active Staff Only plan (staff may assign it)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, '1', { enrollment_status: 'staff_only' });
    const res = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(res.status).toBe(201);
  });
});

// ─── GET /user-memberships ────────────────────────────────────────────────────

describe('GET /user-memberships', () => {
  let gymId: string;
  let umId: number;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM List Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    umId = await createUserMembershipDirect(gymId, memberId, planId);
  });

  it('returns 200 with an array including plan_member_limit', async () => {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const row = res.body.find((r: any) => r.id === umId);
    expect(row).toBeDefined();
    expect(row.plan_member_limit).toBe('2');
  });

  it('filters by member_id', async () => {
    const res = await request
      .get(`/user-memberships?member_id=${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body.every((r: any) => r.member_id === memberId)).toBe(true);
  });
});

// ─── GET /user-memberships — lifecycle_status (#410) ──────────────────────────

describe('GET /user-memberships — lifecycle_status', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Lifecycle Status Gym');
    await createTestMembership(gymId, 'admin');
  });

  async function listLifecycleStatus(umId: number): Promise<string> {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const row = res.body.find((r: any) => r.id === umId);
    expect(row).toBeDefined();
    return row.lifecycle_status;
  }

  it("reports 'pending' for a row whose starts_at is in the future", async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const { insertId: umId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'active', DATE_ADD(CURDATE(), INTERVAL 7 DAY), 29.99)`,
      [gymId, memberId, planId],
    );
    expect(await listLifecycleStatus(umId)).toBe('pending');
  });

  it.each([
    ['active', 0, 'active'],
    ['active', 1, 'pending'],
    ['pending_payment', 1, 'pending_payment'],
    ['in_cart', 1, 'in_cart'],
  ])('#4848: a stored %s row starting in %i day(s) reads %s', async (status, days, expected) => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const { insertId: umId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'active', DATE_ADD(CURDATE(), INTERVAL ? DAY), 29.99)`,
      [gymId, memberId, planId, days],
    );
    await db.query('UPDATE plan_snapshots SET status = ? WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [status, gymId, umId]);
    expect(await listLifecycleStatus(umId)).toBe(expected);
  });

  it("reports 'active' for an ongoing, open-ended row", async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    expect(await listLifecycleStatus(umId)).toBe('active');
  });

  it("reports 'expired' for an active row whose ends_at has passed", async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const { insertId: umId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, ends_at, base_price)
       VALUES (?, ?, ?, 'active', DATE_SUB(CURDATE(), INTERVAL 60 DAY), DATE_SUB(CURDATE(), INTERVAL 1 DAY), 29.99)`,
      [gymId, memberId, planId],
    );
    expect(await listLifecycleStatus(umId)).toBe('expired');
  });

  it("passes through the stored status for 'paused', 'cancelled' and 'expired' rows", async () => {
    for (const status of ['paused', 'cancelled', 'expired'] as const) {
      const memberId = await createMember(gymId);
      const planId = await createPlan(gymId);
      const umId = await createUserMembershipDirect(gymId, memberId, planId, status);
      expect(await listLifecycleStatus(umId)).toBe(status);
    }
  });
});

// ─── GET /user-memberships — advanced filtering (#411) ─────────────────────────

describe('GET /user-memberships — advanced filtering', () => {
  let gymId: string;
  let pendingId: number;
  let activeId: number;
  let expiredId: number;
  let pausedId: number;
  let memberIdForActive: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM Advanced Filters Gym');
    await createTestMembership(gymId, 'admin');

    const planId = await createPlan(gymId);

    const pendingMemberId = await createMember(gymId, 'UM Filter Pending');
    ({ insertId: pendingId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'active', DATE_ADD(CURDATE(), INTERVAL 7 DAY), 29.99)`,
      [gymId, pendingMemberId, planId],
    ));

    memberIdForActive = await createMember(gymId, 'UM Filter Active');
    activeId = await createUserMembershipDirect(gymId, memberIdForActive, planId, 'active');

    const expiredMemberId = await createMember(gymId, 'UM Filter Expired');
    ({ insertId: expiredId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, ends_at, base_price)
       VALUES (?, ?, ?, 'active', DATE_SUB(CURDATE(), INTERVAL 60 DAY), DATE_SUB(CURDATE(), INTERVAL 1 DAY), 29.99)`,
      [gymId, expiredMemberId, planId],
    ));

    const pausedMemberId = await createMember(gymId, 'UM Filter Paused');
    pausedId = await createUserMembershipDirect(gymId, pausedMemberId, planId, 'paused');
  });

  it('filters by a single lifecycle_status value', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=pending')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(pendingId);
    expect(ids).not.toContain(activeId);
    expect(ids).not.toContain(expiredId);
    expect(ids).not.toContain(pausedId);
  });

  it('filters by multiple lifecycle_status values (repeated query param)', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=pending&lifecycle_status=paused')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(pendingId);
    expect(ids).toContain(pausedId);
    expect(ids).not.toContain(activeId);
    expect(ids).not.toContain(expiredId);
  });

  it('filters by multiple lifecycle_status values (comma-separated)', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=expired,paused')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(expiredId);
    expect(ids).toContain(pausedId);
    expect(ids).not.toContain(pendingId);
    expect(ids).not.toContain(activeId);
  });

  it('returns 400 for an invalid lifecycle_status value', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=bogus')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('filters by member_id together with lifecycle_status', async () => {
    const res = await request
      .get(`/user-memberships?member_id=${memberIdForActive}&lifecycle_status=active`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].id).toBe(activeId);
  });

  it('filters by a start_date/end_date range overlapping starts_at/ends_at', async () => {
    // The expired row's window is [-60d, -1d]; a range entirely before it should exclude it.
    const before = await request
      .get('/user-memberships?end_date=' + isoDate(-90))
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(before.status).toBe(200);
    expect(before.body.map((r: any) => r.id)).not.toContain(expiredId);

    // A range overlapping [-60d, -1d] should include it.
    const overlapping = await request
      .get(`/user-memberships?start_date=${isoDate(-30)}&end_date=${isoDate(-10)}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(overlapping.status).toBe(200);
    expect(overlapping.body.map((r: any) => r.id)).toContain(expiredId);
  });

  it('returns 400 for a malformed date filter', async () => {
    const res = await request
      .get('/user-memberships?start_date=not-a-date')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });
});

function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// ─── GET /user-memberships — nif_nie_passport filter (#516) ────────────────────

describe('GET /user-memberships — nif_nie_passport filter', () => {
  let gymId: string;
  let nifId: number;
  let nifMemberId: number;
  let nieId: number;
  let noDocumentId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM NIF Filter Gym');
    await createTestMembership(gymId, 'admin');

    const planId = await createPlan(gymId);

    nifMemberId = await createMember(gymId, 'UM Filter NIF');
    await db.query('UPDATE members SET nif_nie_passport = ? WHERE id = ?', ['12345678Z', nifMemberId]);
    nifId = await createUserMembershipDirect(gymId, nifMemberId, planId, 'active');

    const nieMemberId = await createMember(gymId, 'UM Filter NIE');
    await db.query('UPDATE members SET nif_nie_passport = ? WHERE id = ?', ['X1234567L', nieMemberId]);
    nieId = await createUserMembershipDirect(gymId, nieMemberId, planId, 'active');

    const noDocumentMemberId = await createMember(gymId, 'UM Filter No Document');
    noDocumentId = await createUserMembershipDirect(gymId, noDocumentMemberId, planId, 'active');
  });

  it('matches the complete number of the related member, ignoring case', async () => {
    const res = await request
      .get('/user-memberships?nif_nie_passport=12345678z')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(nifId);
    expect(ids).not.toContain(nieId);
    expect(ids).not.toContain(noDocumentId);
  });

  it('does not match a fragment of the document (#4784)', async () => {
    const res = await request
      .get('/user-memberships?nif_nie_passport=X123')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toEqual([]);
  });

  it('returns all rows when the filter is absent', async () => {
    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(nifId);
    expect(ids).toContain(nieId);
    expect(ids).toContain(noDocumentId);
  });

  it('returns no rows when nothing matches', async () => {
    const res = await request
      .get('/user-memberships?nif_nie_passport=nomatch999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('combines with other active filters', async () => {
    const matching = await request
      .get(`/user-memberships?nif_nie_passport=12345678Z&member_id=${nifMemberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(matching.status).toBe(200);
    expect(matching.body.map((r: any) => r.id)).toEqual([nifId]);

    const nonMatching = await request
      .get(`/user-memberships?nif_nie_passport=12345678Z&member_id=${nifId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(nonMatching.status).toBe(200);
    expect(nonMatching.body.length).toBe(0);
  });

  it('includes the related member document in the response', async () => {
    const res = await request
      .get(`/user-memberships?nif_nie_passport=12345678Z`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body[0].member_nif_nie_passport).toBe('12345678Z');
  });
});

// ─── GET /user-memberships/:id ────────────────────────────────────────────────

describe('GET /user-memberships/:id', () => {
  let gymId: string;
  let umId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM GetById Gym');
    await createTestMembership(gymId, 'admin');
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    umId = await createUserMembershipDirect(gymId, memberId, planId);
  });

  it('returns the membership by id', async () => {
    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(umId);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .get('/user-memberships/9999999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── PUT /user-memberships/:id ────────────────────────────────────────────────

describe('PUT /user-memberships/:id', () => {
  let gymId: string;
  let umId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM Update Gym');
    await createTestMembership(gymId, 'admin');
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    umId = await createUserMembershipDirect(gymId, memberId, planId);
  });

  it('updates status to paused and returns 200', async () => {
    const res = await request
      .put(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'paused' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('paused');
  });

  it('returns 400 for an invalid status', async () => {
    const res = await request
      .put(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'bogus' });
    expect(res.status).toBe(400);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .put('/user-memberships/9999999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'paused' });
    expect(res.status).toBe(404);
  });

  it('returns 403 when a non-admin role attempts to cancel via PUT', async () => {
    const gymFD = await createTestGym('UM PUT Cancel Guard Gym');
    await createTestMembership(gymFD, 'front_desk');
    const memberId = await createMember(gymFD);
    const planId = await createPlan(gymFD);
    const fdUmId = await createUserMembershipDirect(gymFD, memberId, planId);
    const res = await request
      .put(`/user-memberships/${fdUmId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymFD)
      .send({ status: 'cancelled' });
    expect(res.status).toBe(403);
  });
});

// ─── DELETE /user-memberships/:id (cancel) ────────────────────────────────────

describe('DELETE /user-memberships/:id', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Delete Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('cancels a membership and returns 204', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    // #2659 stage 2: started a month ago and unpaid, so access ends yesterday and the plan is `cancelled`
    // at once (a plan running to today or later is `active_cancel_at_period_end`).
    await testAssignmentWrite('UPDATE user_memberships SET starts_at = CURDATE() - INTERVAL 30 DAY WHERE id = ?', [umId]);
    await snapshotTestAssignment(umId); // #2125 M6b-27: the bridge reads the plan snapshot
    const res = await request
      .delete(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(204);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('cancelled');
  });

  // #1694: a cancelled assignment is never open-ended.
  it('stamps an end date when it cancels, and ends an unpaid one the day before (#1196)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    // #2659 stage 2: started a month ago and unpaid, so access ends yesterday and the plan is `cancelled`
    // at once (a plan running to today or later is `active_cancel_at_period_end`).
    await testAssignmentWrite('UPDATE user_memberships SET starts_at = CURDATE() - INTERVAL 30 DAY WHERE id = ?', [umId]);
    await testAssignmentWrite('UPDATE user_memberships SET ends_at = NULL WHERE id = ?', [umId]);
    await snapshotTestAssignment(umId); // #2125 M6b-27: the bridge reads the plan snapshot
    await request.delete(`/user-memberships/${umId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const { rows } = await db.query(`SELECT status, ends_at FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('cancelled');
    expect(rows[0].ends_at).not.toBeNull();

    const other = await createUserMembershipDirect(gymId, await createMember(gymId), planId);
    // A stored end date is not what the member paid for: with nothing paid,
    // access ends the day before the cancellation (cancellationEndDate()).
    await testAssignmentWrite("UPDATE user_memberships SET starts_at = '2020-01-01', ends_at = '2030-01-31' WHERE id = ?", [other]);
    await snapshotTestAssignment(other); // #2125 M6b-27: the bridge reads the plan snapshot
    await request.delete(`/user-memberships/${other}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const ended = await db.query(
      `SELECT DATE_FORMAT(ends_at, '%Y-%m-%d') AS d,
              DATE_FORMAT(UTC_DATE() - INTERVAL 1 DAY, '%Y-%m-%d') AS yesterday
         FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`,
      [other],
    );
    expect(ended.rows[0].d).toBe(ended.rows[0].yesterday);
  });

  it('returns 404 when cancelling an already-cancelled membership', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    await request
      .delete(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    const res = await request
      .delete(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .delete('/user-memberships/9999999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── POST /user-memberships/:id/assign-new-plan (#412) ────────────────────────

describe('POST /user-memberships/:id/assign-new-plan', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Assign New Plan Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    const newPlanId = await createPlan(gymId);
    const res = await request
      .post(`/user-memberships/${umId}/assign-new-plan`)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(401);
  });

  it('returns 403 when a non-admin role (front_desk) attempts to assign a new plan', async () => {
    const gymFD = await createTestGym('UM Assign New Plan FrontDesk Gym');
    await createTestMembership(gymFD, 'front_desk');
    const memberId = await createMember(gymFD);
    const planId = await createPlan(gymFD);
    const umId = await createUserMembershipDirect(gymFD, memberId, planId);
    const newPlanId = await createPlan(gymFD);
    const res = await request
      .post(`/user-memberships/${umId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymFD)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(403);
  });

  it('returns 404 when superseding a gym B membership with gym A credentials', async () => {
    const gymOther = await createTestGym('UM Assign New Plan Other Gym');
    // A different Clerk user is admin in the other gym -- TEST_USER_ID has no
    // membership row there, mirroring the "Tenant isolation" describe above.
    await createTestMembership(gymOther, 'admin', 'other-clerk-user-id');
    const otherMemberId = await createMember(gymOther);
    const otherPlanId = await createPlan(gymOther);
    const otherUmId = await createUserMembershipDirect(gymOther, otherMemberId, otherPlanId);

    // The target plan is valid in the *requesting* gym so the plan lookup
    // itself succeeds -- this isolates the 404 to the cross-gym membership id.
    const newPlanId = await createPlan(gymId);
    const res = await request
      .post(`/user-memberships/${otherUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent membership id', async () => {
    const newPlanId = await createPlan(gymId);
    const res = await request
      .post('/user-memberships/9999999/assign-new-plan')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(404);
  });

  it('returns 400 when membership_plan_id is missing', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    const res = await request
      .post(`/user-memberships/${umId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ starts_at: isoDate(1) });
    expect(res.status).toBe(400);
  });

  it('returns 400 when starts_at is missing', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    const newPlanId = await createPlan(gymId);
    const res = await request
      .post(`/user-memberships/${umId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId });
    expect(res.status).toBe(400);
  });

  it('returns 400 when membership_fee_price overrides the effective price without a discount_reason', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId);
    const newPlanId = await createPlan(gymId);
    const res = await request
      .post(`/user-memberships/${umId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), membership_fee_price: 10 });
    expect(res.status).toBe(400);
  });

  it('drafts the successor, leaves the old row running, and supersedes it on the commit', async () => {
    const memberId = await createMember(gymId, 'UM Assign Active Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(201);
    expect(res.body.id).not.toBe(oldUmId);
    expect(res.body.member_id).toBe(memberId);
    // #1108 stage 1: the successor is a Draft, and the plan it replaces keeps
    // running while it is configured — the replacement is what the Draft is for.
    expect(res.body.status).toBe('in_cart');
    expect(res.body.membership_plan_id).toBe(newPlanId);
    const { rows: stillLive } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [oldUmId]);
    expect(stillLive[0].status).toBe('active');

    // Committing it is where #956's supersede happens, and it needs the same
    // explicit confirmation it needed at assignment time.
    await activateAssignment(gymId, res.body.id, { confirm: true });

    // #956 Q3: a superseded row is cancelled with its dates stamped, not expired.
    const { rows: oldRows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [oldUmId]);
    expect(oldRows[0].status).toBe('superseded');

    // The new membership gets its own owner row in user_membership_members,
    // just like POST / does.
    const { rows: newOwnerRows } = await legacyChildQuery(
      'SELECT member_id, is_owner FROM user_membership_members WHERE user_membership_id = ?',
      [res.body.id],
    );
    expect(newOwnerRows).toHaveLength(1);
    expect(newOwnerRows[0].member_id).toBe(memberId);
    expect(Boolean(newOwnerRows[0].is_owner)).toBe(true);

    const list = await request
      .get(`/user-memberships?member_id=${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    // ORDER BY starts_at DESC -- the newly-assigned (later starts_at) row comes first.
    expect(list.body[0].id).toBe(res.body.id);
    expect(list.body[0].status).toBe('active');
    expect(list.body[1].id).toBe(oldUmId);
    expect(list.body[1].status).toBe('superseded');
  });

  it('supersedes a paused membership the same way, on the commit (old row -> cancelled)', async () => {
    const memberId = await createMember(gymId, 'UM Assign Paused Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'paused');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    // `paused` counts as the one plan (#956 Q2), so the commit still confirms.
    await activateAssignment(gymId, res.body.id, { confirm: true });

    const { rows: oldRows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [oldUmId]);
    expect(oldRows[0].status).toBe('superseded');
  });

  it('leaves an already-terminal (cancelled) membership untouched while still creating a new Draft', async () => {
    const memberId = await createMember(gymId, 'UM Assign Cancelled Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'cancelled');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    expect(res.body.membership_plan_id).toBe(newPlanId);

    // Nothing is live, so the commit needs no confirmation at all.
    await activateAssignment(gymId, res.body.id);
    const { rows: newRows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [res.body.id]);
    expect(newRows[0].status).toBe('active');

    // The terminal old row is left exactly as it was -- never flipped to 'expired'.
    const { rows: oldRows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [oldUmId]);
    expect(oldRows[0].status).toBe('cancelled');
  });

  it('accepts a membership_fee_price override together with a discount_reason', async () => {
    const memberId = await createMember(gymId, 'UM Assign Discount Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        membership_plan_id: newPlanId,
        starts_at: isoDate(1),
        membership_fee_price: 5,
        discount_reason: 'Loyalty discount',
      });
    expect(res.status).toBe(201);
    // The negotiated fee is the assignment's own frozen Membership Fee since
    // #635 stage 15 — there is no second stored price for it to live in.
    expect(Number(res.body.membership_fee_price)).toBe(5);
    expect(Number(res.body.membership_fee)).toBe(5);
    expect(res.body.discount_reason).toBe('Loyalty discount');
  });

  // ─── promotion_ids (#628) ──────────────────────────────────────────────────

  it('applies the selected stackable promotions to the newly assigned plan', async () => {
    const memberId = await createMember(gymId, 'UM Assign Promo Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    const promoA = await createPromotion(gymId, newPlanId, `Assign-Stack-A-${Date.now()}`, true);
    const promoB = await createPromotion(gymId, newPlanId, `Assign-Stack-B-${Date.now()}`, true);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [promoA, promoB] });
    expect(res.status).toBe(201);
    expect(res.body.applied_promotion_ids).toEqual([promoA, promoB]);

    const { rows } = await legacyChildQuery(
      "SELECT promotion_id FROM user_membership_promotions WHERE user_membership_id = ? AND status = 'applied' ORDER BY promotion_id",
      [res.body.id],
    );
    expect(rows.map((r: any) => r.promotion_id).sort()).toEqual([promoA, promoB].sort());
  });

  it('refuses a new-members-only promotion for a Member who already has a plan (#634 §3)', async () => {
    const memberId = await createMember(gymId, 'UM Assign New Members Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    const promoId = await createPromotion(gymId, newPlanId, `Assign-NewOnly-${Date.now()}`, true, true);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [promoId] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/new members/i);

    // Validated up front: the plan must not have been assigned (#628).
    const { rows } = await db.query(
      `SELECT id FROM ${TEST_ASSIGNMENTS} um WHERE member_id = ? AND membership_plan_id = ?`,
      [memberId, newPlanId],
    );
    expect(rows).toHaveLength(0);
  });

  it('assigns with no promotions when promotion_ids is omitted', async () => {
    const memberId = await createMember(gymId, 'UM Assign No Promo Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    await createPromotion(gymId, newPlanId, `Assign-Unselected-${Date.now()}`, true);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1) });
    expect(res.status).toBe(201);

    const { rows } = await legacyChildQuery(
      'SELECT id FROM user_membership_promotions WHERE user_membership_id = ?',
      [res.body.id],
    );
    expect(rows).toHaveLength(0);
  });

  it('rejects a non-stackable promotion combined with another one, without assigning the plan', async () => {
    const memberId = await createMember(gymId, 'UM Assign Stacking Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    const exclusive = await createPromotion(gymId, newPlanId, `Assign-Exclusive-${Date.now()}`, false);
    const stackable = await createPromotion(gymId, newPlanId, `Assign-Stackable-${Date.now()}`, true);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [exclusive, stackable] });
    expect(res.status).toBe(400);

    // Nothing was persisted: the superseded plan is still active and no new row exists.
    const { rows } = await db.query(
      `SELECT id, status FROM ${TEST_ASSIGNMENTS} um WHERE member_id = ? AND gym_id = ?`,
      [memberId, gymId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(oldUmId);
    expect(rows[0].status).toBe('active');
  });

  it('accepts a single non-stackable promotion', async () => {
    const memberId = await createMember(gymId, 'UM Assign Exclusive Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    const exclusive = await createPromotion(gymId, newPlanId, `Assign-Only-Exclusive-${Date.now()}`, false);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [exclusive] });
    expect(res.status).toBe(201);

    const { rows } = await legacyChildQuery(
      "SELECT promotion_id FROM user_membership_promotions WHERE user_membership_id = ? AND status = 'applied'",
      [res.body.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].promotion_id).toBe(exclusive);
  });

  it('rejects a promotion that does not target the plan being assigned', async () => {
    const memberId = await createMember(gymId, 'UM Assign Mismatch Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const otherPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');
    const promoId = await createPromotion(gymId, otherPlanId, `Assign-Mismatch-${Date.now()}`, true);

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [promoId] });
    expect(res.status).toBe(400);
  });

  it("returns 404 for another gym's promotion id", async () => {
    const gymOther = await createTestGym('UM Assign Promo Other Gym');
    const otherPlanId = await createPlan(gymOther);
    const otherPromoId = await createPromotion(gymOther, otherPlanId, `Assign-Foreign-${Date.now()}`, true);

    const memberId = await createMember(gymId, 'UM Assign Foreign Promo Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: [otherPromoId] });
    expect(res.status).toBe(404);
  });

  it('returns 400 when promotion_ids is not a list of ids', async () => {
    const memberId = await createMember(gymId, 'UM Assign Bad Promo Payload Member');
    const oldPlanId = await createPlan(gymId);
    const newPlanId = await createPlan(gymId);
    const oldUmId = await createUserMembershipDirect(gymId, memberId, oldPlanId, 'active');

    const res = await request
      .post(`/user-memberships/${oldUmId}/assign-new-plan`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ membership_plan_id: newPlanId, starts_at: isoDate(1), promotion_ids: 'not-an-array' });
    expect(res.status).toBe(400);
  });
});

// ─── GET /user-memberships/:id/members (#374) ─────────────────────────────────

describe('GET /user-memberships/:id/members', () => {
  let gymId: string;
  let owner: number;
  let umId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UM Members Get Gym');
    await createTestMembership(gymId, 'admin');
    owner = await createMember(gymId, 'Owner Member');
    const planId = await createPlan(gymId, '2');
    umId = await createUserMembershipDirect(gymId, owner, planId);
  });

  it('returns the member_limit and an owner-first members list', async () => {
    const res = await request
      .get(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.member_limit).toBe('2');
    expect(res.body.members).toHaveLength(1);
    expect(res.body.members[0].member_id).toBe(owner);
    expect(Boolean(res.body.members[0].is_owner)).toBe(true);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .get('/user-memberships/9999999/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── POST /user-memberships/:id/members (#374) ────────────────────────────────

describe('POST /user-memberships/:id/members', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Members Add Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 400 when member_id is missing', async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(400);
  });

  it('returns 404 when the membership does not exist', async () => {
    const other = await createMember(gymId);
    const res = await request
      .post('/user-memberships/9999999/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: other });
    expect(res.status).toBe(404);
  });

  it('returns 404 when member_id does not exist in this gym', async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: 9999999 });
    expect(res.status).toBe(404);
  });

  it('returns 404 when member_id is soft-deleted', async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const deleted = await createMember(gymId);
    await db.query('UPDATE members SET deleted_at = NOW() WHERE id = ?', [deleted]);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: deleted });
    expect(res.status).toBe(404);
  });

  it('adds a covered member on a "2" plan and returns 201 with both members', async () => {
    const owner = await createMember(gymId);
    const partner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: partner });
    expect(res.status).toBe(201);
    expect(res.body).toHaveLength(2);
    const ids = res.body.map((m: any) => m.member_id);
    expect(ids).toContain(owner);
    expect(ids).toContain(partner);
  });

  it("returns 400 with a member-limit message on a '1' plan when adding a second member", async () => {
    const owner = await createMember(gymId);
    const other = await createMember(gymId);
    const planId = await createPlan(gymId, '1');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: other });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/member limit/i);
  });

  it("returns 400 with a member-limit message on a '2' plan when adding a third member", async () => {
    const owner = await createMember(gymId);
    const second = await createMember(gymId);
    const third = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: second });
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: third });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/member limit/i);
  });

  it("allows adding several covered members on a 'family' plan (unlimited)", async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, 'family');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    for (let i = 0; i < 4; i++) {
      const extra = await createMember(gymId);
      const res = await request
        .post(`/user-memberships/${umId}/members`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ member_id: extra });
      expect(res.status).toBe(201);
    }
    const { rows } = await legacyChildQuery(
      'SELECT COUNT(*) AS n FROM user_membership_members WHERE user_membership_id = ?',
      [umId],
    );
    expect(Number(rows[0].n)).toBe(5); // owner + 4 added
  });

  it('returns 409 when the same member is added twice to the same membership', async () => {
    // Uses a 'family' (unlimited) plan so the duplicate hits the unique-constraint
    // check rather than being pre-empted by the member-limit check (limit is
    // checked before the insert, so a capped plan would return 400 first).
    const owner = await createMember(gymId);
    const partner = await createMember(gymId);
    const planId = await createPlan(gymId, 'family');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: partner });
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: partner });
    expect(res.status).toBe(409);
  });

  it('returns 403 when a read-only role (accountant) attempts to add a member', async () => {
    const gymRO = await createTestGym('UM Members Add RO Gym');
    await createTestMembership(gymRO, 'accountant');
    const owner = await createMember(gymRO);
    const partner = await createMember(gymRO);
    const planId = await createPlan(gymRO, '2');
    const umId = await createUserMembershipDirect(gymRO, owner, planId);
    const res = await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymRO)
      .send({ member_id: partner });
    expect(res.status).toBe(403);
  });
});

// ─── DELETE /user-memberships/:id/members/:memberId (#374) ───────────────────

describe('DELETE /user-memberships/:id/members/:memberId', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Members Remove Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 404 when the member is not covered by this membership', async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const notCovered = await createMember(gymId);
    const res = await request
      .delete(`/user-memberships/${umId}/members/${notCovered}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('removes the owner from the beneficiaries without ending their ownership (#2125 stage 22)', async () => {
    const owner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    const res = await request
      .delete(`/user-memberships/${umId}/members/${owner}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(204);
    const { rows } = await db.query(`SELECT member_id FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(Number(rows[0].member_id)).toBe(owner);
    const list = await request.get(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.body.members.map((m: any) => Number(m.member_id))).not.toContain(owner);
  });

  it('removes a non-owner covered member and returns 204', async () => {
    const owner = await createMember(gymId);
    const partner = await createMember(gymId);
    const planId = await createPlan(gymId, '2');
    const umId = await createUserMembershipDirect(gymId, owner, planId);
    await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: partner });

    const res = await request
      .delete(`/user-memberships/${umId}/members/${partner}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(204);

    const { rows } = await legacyChildQuery(
      'SELECT * FROM user_membership_members WHERE user_membership_id = ? AND member_id = ?',
      [umId, partner],
    );
    expect(rows).toHaveLength(0);
  });

  it('returns 403 when a read-only role (accountant) attempts to remove a member', async () => {
    const gymRO = await createTestGym('UM Members Remove RO Gym');
    await createTestMembership(gymRO, 'accountant');
    const owner = await createMember(gymRO);
    const partner = await createMember(gymRO);
    const planId = await createPlan(gymRO, '2');
    const umId = await createUserMembershipDirect(gymRO, owner, planId);
    await legacyChildQuery(
      'INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 0)',
      [gymRO, umId, partner],
    );
    const res = await request
      .delete(`/user-memberships/${umId}/members/${partner}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymRO);
    expect(res.status).toBe(403);
  });
});

// ─── PUT /user-memberships/:id — status transitions (#511 §10) ───────────────
// ALLOWED_TRANSITIONS: draft -> active|cancelled; active -> paused|cancelled;
// paused -> active|cancelled; cancelled/expired -> (none). Validated for any
// direct `status` set via PUT. #1108 brought `draft` back (migration 227) and
// left `awaiting_payment` retired, so a PUT naming that one is still a 400 on
// the vocabulary; `draft` is a 400 on the transition table instead, and
// committing a Draft goes through POST /:id/activate rather than this route.

describe('PUT /user-memberships/:id — status transitions (#511 §10)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Transitions Gym');
    await createTestMembership(gymId, 'admin');
  });

  async function seedAndPut(fromStatus: Parameters<typeof createUserMembershipDirect>[3], toStatus: string) {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, fromStatus);
    const res = await request
      .put(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: toStatus });
    return { res, umId };
  }

  it('allows active -> paused', async () => {
    const { res } = await seedAndPut('active', 'paused');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('paused');
  });

  it('allows paused -> active', async () => {
    const { res } = await seedAndPut('paused', 'active');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
  });

  it('rejects a PUT to the still-retired status awaiting_payment with a 400 (#786)', async () => {
    const { res, umId } = await seedAndPut('active', 'awaiting_payment');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/status must be one of/);
    expect(res.body.error).not.toMatch(/awaiting_payment/);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('active');
  });

  it('rejects active -> in_cart as a transition rather than as an unknown status (#1108)', async () => {
    // `in_cart` (`draft` until migration 436) is a status the router knows, so the 400 is
    // the transition table's and not the vocabulary's: nothing ever goes *back*
    // into a Draft, which is why it has no inbound edge.
    const { res, umId } = await seedAndPut('active', 'in_cart');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Cannot transition/);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('active');
  });

  it('rejects cancelled -> paused with a 400 and an explanatory message', async () => {
    const { res } = await seedAndPut('cancelled', 'paused');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cancelled/);
  });

  it('rejects any transition out of cancelled', async () => {
    const { res } = await seedAndPut('cancelled', 'active');
    expect(res.status).toBe(400);
  });

  it('rejects any transition out of expired', async () => {
    const { res } = await seedAndPut('expired', 'active');
    expect(res.status).toBe(400);
  });

  it('leaves the stored status unchanged after a rejected transition', async () => {
    const { res, umId } = await seedAndPut('expired', 'paused');
    expect(res.status).toBe(400);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('expired');
  });
});

// ─── Retired pre-activation statuses (#786, revisited by #1108) ──────────────
// #511 stage 1 added 'draft' and 'awaiting_payment' plus a Submit action
// (draft -> awaiting_payment) that no insert or payment path ever wired. #786
// retired all three: the route is gone and migration 198 narrowed the CHECK.
// #1108 stage 1 brought `draft` back — with the insert paths and the commit
// transition that make it reachable, which is what 198 said was missing — and
// left `awaiting_payment` and `/submit` retired.

describe('retired pre-activation statuses (#786)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Retired Statuses Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('POST /user-memberships/:id/submit no longer exists (404) and leaves the assignment untouched', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${umId}/submit`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
    const { rows } = await db.query(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('active');
  });

  it('the status CHECK still refuses a row inserted as awaiting_payment', async () => {
    // #1108 stage 1 (migration 227) brought `draft` back and left this one
    // retired: #1108's second pre-activation state is *Pending Payment*, which
    // arrives with stage 2's Save & Pay rather than as a value nothing writes.
    // #2125 M6b-51d-7c-2: the status is the plan snapshot's, whose CHECK is the one that refuses it.
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await expect(db.query(
      `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at)
       VALUES (?, ?, ?, 'awaiting_payment', CURDATE())`,
      [gymId, memberId, planId],
    )).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
  });

  it('the status CHECK accepts a row inserted as draft again (#1108, migration 227)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const { insertId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'in_cart', CURDATE(), 29.99)`,
      [gymId, memberId, planId],
    );
    expect(insertId).toBeGreaterThan(0);
  });

  it('the list filter rejects the retired lifecycle_status awaiting_payment', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=awaiting_payment')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('the list filter accepts lifecycle_status=in_cart (#2949 stage 3)', async () => {
    const res = await request
      .get('/user-memberships?lifecycle_status=in_cart')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
  });
});

// ─── POST /user-memberships/:id/pause (#511) ──────────────────────────────────

describe('POST /user-memberships/:id/pause', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Pause Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request.post(`/user-memberships/${umId}/pause`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when a read-only role (accountant) attempts to pause', async () => {
    const gymRO = await createTestGym('UM Pause RO Gym');
    await createTestMembership(gymRO, 'accountant');
    const memberId = await createMember(gymRO);
    const planId = await createPlan(gymRO);
    const umId = await createUserMembershipDirect(gymRO, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${umId}/pause`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymRO);
    expect(res.status).toBe(403);
  });

  it('returns 404 when pausing a gym B membership with gym A credentials', async () => {
    const gymOther = await createTestGym('UM Pause Other Gym');
    await createTestMembership(gymOther, 'admin', 'other-clerk-user-id');
    const memberId = await createMember(gymOther);
    const planId = await createPlan(gymOther);
    const otherUmId = await createUserMembershipDirect(gymOther, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${otherUmId}/pause`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .post('/user-memberships/9999999/pause')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 400 when pausing from any status other than active', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'cancelled');
    const res = await request
      .post(`/user-memberships/${umId}/pause`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cancelled/);
  });

  it('transitions active -> paused, recording a billing_events row and an audit log', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${umId}/pause`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('paused');

    const event = await latestStatusChangeEvent(gymId, umId);
    expect(event).not.toBeNull();
    expect(event.previous_status).toBe('active');
    expect(event.new_status).toBe('paused');

    const auditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'pause');
    expect(auditRow).not.toBeNull();
  });
});

// ─── POST /user-memberships/:id/reactivate (#511) ─────────────────────────────

describe('POST /user-memberships/:id/reactivate', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Reactivate Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'paused');
    const res = await request.post(`/user-memberships/${umId}/reactivate`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when a read-only role (accountant) attempts to reactivate', async () => {
    const gymRO = await createTestGym('UM Reactivate RO Gym');
    await createTestMembership(gymRO, 'accountant');
    const memberId = await createMember(gymRO);
    const planId = await createPlan(gymRO);
    const umId = await createUserMembershipDirect(gymRO, memberId, planId, 'paused');
    const res = await request
      .post(`/user-memberships/${umId}/reactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymRO);
    expect(res.status).toBe(403);
  });

  it('returns 404 when reactivating a gym B membership with gym A credentials', async () => {
    const gymOther = await createTestGym('UM Reactivate Other Gym');
    await createTestMembership(gymOther, 'admin', 'other-clerk-user-id');
    const memberId = await createMember(gymOther);
    const planId = await createPlan(gymOther);
    const otherUmId = await createUserMembershipDirect(gymOther, memberId, planId, 'paused');
    const res = await request
      .post(`/user-memberships/${otherUmId}/reactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .post('/user-memberships/9999999/reactivate')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 400 when reactivating from any status other than paused', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${umId}/reactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/active/);
  });

  it('transitions paused -> active, recording a billing_events row and an audit log', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'paused');
    const res = await request
      .post(`/user-memberships/${umId}/reactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');

    const event = await latestStatusChangeEvent(gymId, umId);
    expect(event).not.toBeNull();
    expect(event.previous_status).toBe('paused');
    expect(event.new_status).toBe('active');

    const auditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'reactivate');
    expect(auditRow).not.toBeNull();
  });
});

// ─── POST /user-memberships/:id/close (#511 §7) ───────────────────────────────
// Admin-only, mirroring DELETE's cancel restriction. Closeable from
// active/paused; warns (409) + requires `confirm: true` when
// next_billing_date is today or in the future; closes immediately otherwise.

describe('POST /user-memberships/:id/close', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Close Gym');
    await createTestMembership(gymId, 'admin');
  });

  // #1325 PR 3c: what is pending is a scheduled event of the member's ProductSet.
  async function setNextBillingDate(umId: number, dateExpr: string | null) {
    const { rows } = await db.query<{ member_id: number }>(`SELECT member_id FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    await clearScheduledEvents(gymId, rows[0].member_id);
    if (dateExpr !== null) await seedScheduledEvent(gymId, rows[0].member_id, umId, dateExpr);
  }

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request.post(`/user-memberships/${umId}/close`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when a non-admin role (front_desk) attempts to close', async () => {
    const gymFD = await createTestGym('UM Close FrontDesk Gym');
    await createTestMembership(gymFD, 'front_desk');
    const memberId = await createMember(gymFD);
    const planId = await createPlan(gymFD);
    const umId = await createUserMembershipDirect(gymFD, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${umId}/close`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymFD);
    expect(res.status).toBe(403);
  });

  it('returns 404 when closing a gym B membership with gym A credentials', async () => {
    const gymOther = await createTestGym('UM Close Other Gym');
    await createTestMembership(gymOther, 'admin', 'other-clerk-user-id');
    const memberId = await createMember(gymOther);
    const planId = await createPlan(gymOther);
    const otherUmId = await createUserMembershipDirect(gymOther, memberId, planId, 'active');
    const res = await request
      .post(`/user-memberships/${otherUmId}/close`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .post('/user-memberships/9999999/close')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it.each(['cancelled', 'expired'] as const)(
    'returns 400 when closing from status %s',
    async (status) => {
      const memberId = await createMember(gymId);
      const planId = await createPlan(gymId);
      const umId = await createUserMembershipDirect(gymId, memberId, planId, status);
      const res = await request
        .post(`/user-memberships/${umId}/close`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(new RegExp(status));
    },
  );

  it('closes immediately (no confirm needed) when there is no pending next_billing_date', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    // #2659 stage 2: started a month ago and unpaid, so access ends yesterday and the plan is `cancelled`
    // at once (a plan running to today or later is `active_cancel_at_period_end`).
    await testAssignmentWrite('UPDATE user_memberships SET starts_at = CURDATE() - INTERVAL 30 DAY WHERE id = ?', [umId]);
    await snapshotTestAssignment(umId); // #2125 M6b-27: the bridge reads the plan snapshot
    await setNextBillingDate(umId, null);

    const res = await request
      .post(`/user-memberships/${umId}/close`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');

    const { rows } = await db.query(`SELECT status, closed_at FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    expect(rows[0].status).toBe('cancelled');
    expect(rows[0].closed_at).not.toBeNull();

    const event = await latestStatusChangeEvent(gymId, umId);
    expect(event).not.toBeNull();
    expect(event.previous_status).toBe('active');
    expect(event.new_status).toBe('cancelled');

    const auditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'close');
    expect(auditRow).not.toBeNull();
  });

  it('closes immediately when next_billing_date is in the past', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    // #2659 stage 2: started a month ago and unpaid, so access ends yesterday and the plan is `cancelled`
    // at once (a plan running to today or later is `active_cancel_at_period_end`).
    await testAssignmentWrite('UPDATE user_memberships SET starts_at = CURDATE() - INTERVAL 30 DAY WHERE id = ?', [umId]);
    await snapshotTestAssignment(umId); // #2125 M6b-27: the bridge reads the plan snapshot
    await setNextBillingDate(umId, 'DATE_SUB(CURDATE(), INTERVAL 1 DAY)');

    const res = await request
      .post(`/user-memberships/${umId}/close`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });

  // #1325 PR 3: a plan a ProductSet projects is closed by retiring the set — a
  // new, empty version whose activation replaces the obsolete future events —
  // so there is no unused value to warn about and no confirm to ask for.
  it('closes a projected plan with a future scheduled event: the event is replaced, nothing is charged', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    // #2659 stage 2: started a month ago and unpaid, so access ends yesterday and the plan is `cancelled`
    // at once (a plan running to today or later is `active_cancel_at_period_end`).
    await testAssignmentWrite('UPDATE user_memberships SET starts_at = CURDATE() - INTERVAL 30 DAY WHERE id = ?', [umId]);
    await snapshotTestAssignment(umId); // #2125 M6b-27: the bridge reads the plan snapshot
    await setNextBillingDate(umId, 'DATE_ADD(CURDATE(), INTERVAL 7 DAY)');

    const res = await request
      .post(`/user-memberships/${umId}/close`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');

    const { rows: scheduled } = await db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
        WHERE ps.owner_member_id = ? AND be.event_type = 'charge_created' AND be.billing_date > CURDATE()`, [memberId]);
    expect(Number(scheduled[0].n)).toBe(0);
  });
});

// ─── GET /user-memberships/:id — audit metadata (#511 stage 2) ───────────────
// #1182 stage 3: created_by / modified_by / modified_at are the row's own
// plain-text snapshots, written by every path that creates or changes it and
// reported on the list and the single-resource GET alike. The mocked Clerk user
// resolves to actorName 'Test User' (see setup.ts).

describe('GET /user-memberships/:id — audit metadata (#511 stage 2)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Audit Metadata Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('sets created_by and leaves modified_by/modified_at null right after creation', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const createRes = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(createRes.status).toBe(201);
    const umId = createRes.body.id;

    // recordAudit is fire-and-forget -- wait for the 'create' row to land
    // before asserting on the audit-derived fields.
    const auditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'create');
    expect(auditRow).not.toBeNull();

    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.created_by).toBe('Test User');
    expect(res.body.modified_by).toBeNull();
    expect(res.body.modified_at).toBeNull();
  });

  it('sets modified_by/modified_at after a mutation (pause), while created_by still reflects creation', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const createRes = await request
      .post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: memberId, membership_plan_id: planId, starts_at: '2026-01-01' });
    expect(createRes.status).toBe(201);
    const umId = createRes.body.id;
    await waitForAuditLog(gymId, 'user_membership', umId, 'create');
    // #1108 stage 1: assignment creates a Draft, and pausing something that has
    // never been active says nothing — there is no `draft -> paused` edge. The
    // mutation this test is about is the pause, so the Draft is committed first.
    await activateAssignment(gymId, umId);

    const pauseRes = await request
      .post(`/user-memberships/${umId}/pause`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(pauseRes.status).toBe(200);
    const pauseAuditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'pause');
    expect(pauseAuditRow).not.toBeNull();

    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.created_by).toBe('Test User');
    expect(res.body.modified_by).toBe('Test User');
    expect(res.body.modified_at).not.toBeNull();
  });

  it('sets modified_by/modified_at after a PUT edit as well', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');

    const putRes = await request
      .put(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'paused' });
    expect(putRes.status).toBe(200);
    const putAuditRow = await waitForAuditLog(gymId, 'user_membership', umId, 'update');
    expect(putAuditRow).not.toBeNull();

    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    // createUserMembershipDirect is a raw DB insert, so it snapshots no creation
    // actor (#958, migration 215) -- only the modified_* fields from the PUT are
    // exercised here.
    expect(res.body.created_by).toBeNull();
    expect(res.body.modified_by).toBe('Test User');
    expect(res.body.modified_at).not.toBeNull();
  });

  // #958 moved the creation actor onto the row (migration 215), so the list
  // carries it like any other column — that is the whole point: the Member's
  // plan cards show *Created by* without one `audit_logs` subquery per row. What
  // stays off the list is the *modified* pair, which is still derived.
  it('carries the stored creation actor on the list endpoint; the stored modified pair is present and NULL until a writer snapshots it (#1325)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');

    const res = await request
      .get('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const row = res.body.find((r: any) => r.id === umId);
    expect(row).toBeDefined();
    // A raw DB insert snapshots no actor, so the column is present and null.
    expect(row.created_by).toBeNull();
    // The stored modified pair rides on the list too; a raw insert has none.
    expect(row.modified_by).toBeNull();
    expect(row.modified_at).toBeNull();
    expect(row.last_modified_at).toBeUndefined();
  });
});

// ─── GET /user-memberships/:id — expanded detail (#511 stage 3) ──────────────

describe('GET /user-memberships/:id — expanded detail (#511 stage 3)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Expanded Detail Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('includes members, billing_policy, the #635 snapshot and promotions', async () => {
    const owner = await createMember(gymId, 'UM Expanded Owner');
    const partner = await createMember(gymId, 'UM Expanded Partner');
    const planId = await createPlan(gymId, '2');
    await setBillingPolicy(gymId, planId, 1, 'month');
    const activityTypeId = await createActivityType(gymId);
    const umId = await createUserMembershipDirect(gymId, owner, planId, 'active');
    await request
      .post(`/user-memberships/${umId}/members`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ member_id: partner });

    const centerId = await createCenter(gymId);
    const eventId = await createCalendarEvent(gymId, centerId, activityTypeId);
    await createUsageBooking(gymId, centerId, owner, eventId);

    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);

    expect(res.body.members).toHaveLength(2);
    expect(res.body.members.map((m: any) => m.member_id).sort()).toEqual([owner, partner].sort());

    expect(res.body.billing_policy).toMatchObject({ recurring_billing_interval: 1, recurring_billing_unit: 'month' });

    // #635 stage 4: Charge Benefits are gone from the Assigned Plan entirely.
    expect(res.body.charge_benefits).toBeUndefined();

    // #635 stage 4: Included Services are gone too — the assignment reports its
    // own snapshot instead of the Plan's live activity allowances.
    expect(res.body.activity_allowances).toBeUndefined();
    expect(res.body.snapshot).toBeDefined();

    expect(Array.isArray(res.body.promotions)).toBe(true);

    expect(res.body.billing_events).toBeDefined();
    expect(res.body.billing_events).not.toHaveProperty('projected');
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .get('/user-memberships/9999999')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── GET /user-memberships/:id/billing-events (#511 stage 3, issue thread Q2) ─
// Range rule: all events affected by an applied promotion, plus the events
// covering the following two calendar months after the last one; with no
// applicable promotion, the next two calendar months from the billing start
// date. Every assignment reads its persisted ledger: the computed projection
// #511 gave a `draft` went with that status (#786).

describe('GET /user-memberships/:id/billing-events (#511 stage 3)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Billing Events Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    const umId = await createUserMembershipDirect(gymId, memberId, planId, 'active');
    const res = await request.get(`/user-memberships/${umId}/billing-events`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 404 for a non-existent membership', async () => {
    const res = await request
      .get('/user-memberships/9999999/billing-events')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('returns 404 accessing a gym B membership with gym A credentials', async () => {
    const gymOther = await createTestGym('UM Billing Events Other Gym');
    await createTestMembership(gymOther, 'admin', 'other-clerk-user-id');
    const otherMemberId = await createMember(gymOther);
    const otherPlanId = await createPlan(gymOther);
    const otherUmId = await createUserMembershipDirect(gymOther, otherMemberId, otherPlanId, 'active');
    const res = await request
      .get(`/user-memberships/${otherUmId}/billing-events`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('queries the persisted ledger for an active plan and covers the next 2 calendar months with no promotions', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 40, '2026-01-01');
    await insertBillingEvent(gymId, umId, memberId, 'status_changed', 0, '2026-01-01 10:00:00');
    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 40, '2026-02-01 10:00:00');
    // Outside the [2026-01-01, 2026-03-01] range with no promotions applied.
    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 40, '2026-05-01 10:00:00');

    const res = await request
      .get(`/user-memberships/${umId}/billing-events`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('projected');
    expect(res.body.events.every((e: any) => !('projected' in e))).toBe(true);
    expect(res.body.range_start).toBe('2026-01-01');
    expect(res.body.range_end).toBe('2026-03-01');
    expect(res.body.events.map((e: any) => e.event_type)).toEqual(['status_changed', 'recurring_payment']);
    expect(res.body.events.every((e: any) => !e.promotion_affected)).toBe(true);
  });

  it('tags persisted events within an applied promotion window and extends the range past the last one', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const promoId = await createPromotion(gymId, planId, `Submitted-Promo-${Date.now()}`);
    await setPromotionMembershipFeeBenefit(gymId, promoId, 'fixed_discount', 10, null);
    // #1863: a Plan Promotion goes on a plan added in a Draft; the plan is then committed.
    const umId = await createTestDraftAssignment(gymId, memberId, planId,
      { startsAt: '2026-01-01', config: { base_price: 40 } });
    const applyRes = await applyPromotionViaApi(gymId, umId, promoId);
    expect(applyRes.status).toBe(201);
    await activateTestAssignment(gymId, umId);
    // Still-applied (no revoked_at) -> an open-ended window from applied_at.
    await legacyChildQuery(
      'UPDATE user_membership_promotions SET applied_at = ? WHERE user_membership_id = ? AND promotion_id = ?',
      ['2026-02-01', umId, promoId],
    );
    // Applying the promotion for real also recorded its own 'adjustment'
    // billing_events row at the (real, present-day) moment it was applied —
    // clear it so this test's assertions only reflect the explicit fixture
    // events below, at their controlled dates.
    await db.query("DELETE FROM billing_events WHERE gym_id = ? AND member_id = ? AND event_type = 'adjustment'", [gymId, memberId]);

    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 40, '2026-01-01 10:00:00');
    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 30, '2026-02-01 10:00:00');
    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 30, '2026-05-01 10:00:00');

    const res = await request
      .get(`/user-memberships/${umId}/billing-events`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    // Last promotion-affected event is 2026-05-01 (still open-ended) -> range_end = 2026-07-01.
    expect(res.body.range_end).toBe('2026-07-01');
    expect(res.body.events.map((e: any) => e.created_at ? String(e.created_at).slice(0, 10) : null))
      .toEqual(['2026-01-01', '2026-02-01', '2026-05-01']);
    expect(res.body.events[0].promotion_affected).toBe(false);
    expect(res.body.events[1].promotion_affected).toBe(true);
    expect(res.body.events[2].promotion_affected).toBe(true);
  });

  it('excludes events after a promotion is revoked from the tagged/last-affected calculation', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const promoId = await createPromotion(gymId, planId, `Revoked-Promo-${Date.now()}`);
    await setPromotionMembershipFeeBenefit(gymId, promoId, 'fixed_discount', 10, null);
    // #1863: a Plan Promotion goes on a plan added in a Draft; the plan is then committed.
    const umId = await createTestDraftAssignment(gymId, memberId, planId,
      { startsAt: '2026-01-01', config: { base_price: 40 } });
    const applyRes = await applyPromotionViaApi(gymId, umId, promoId);
    expect(applyRes.status).toBe(201);
    await activateTestAssignment(gymId, umId);
    const revokeRes = await request
      .delete(`/user-memberships/${umId}/promotions/${promoId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(revokeRes.status).toBe(200);
    await legacyChildQuery(
      'UPDATE user_membership_promotions SET applied_at = ?, revoked_at = ? WHERE user_membership_id = ? AND promotion_id = ?',
      ['2026-01-01', '2026-02-01', umId, promoId],
    );
    // Applying/revoking for real also recorded their own 'adjustment'
    // billing_events rows at the (real, present-day) moment they happened —
    // clear them so this test's assertions only reflect the explicit
    // fixture events below, at their controlled dates.
    await db.query("DELETE FROM billing_events WHERE gym_id = ? AND member_id = ? AND event_type = 'adjustment'", [gymId, memberId]);

    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 30, '2026-01-15 10:00:00');
    // After revoked_at -> not promotion-affected, and (being the only
    // promotion-affected event) the range stops 2 months after 2026-01-15.
    await insertBillingEvent(gymId, umId, memberId, 'recurring_payment', 40, '2026-06-01 10:00:00');

    const res = await request
      .get(`/user-memberships/${umId}/billing-events`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.range_end).toBe('2026-03-15');
    expect(res.body.events).toHaveLength(1);
    expect(res.body.events[0].promotion_affected).toBe(true);
  });

  it('returns fewer events when the plan ends before the full range', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 40, '2026-01-01', '2026-01-20');
    await insertBillingEvent(gymId, umId, memberId, 'status_changed', 0, '2026-01-01 10:00:00');

    const res = await request
      .get(`/user-memberships/${umId}/billing-events`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.range_end).toBe('2026-01-20');
    expect(res.body.events).toHaveLength(1);
  });
});

// ─── Billing Simulation (#629 stage 1) ────────────────────────────────────────
// Mounted at /user-memberships/member/:memberId/billing-simulation (app.ts).
// The engine itself is unit-tested in billing-simulation.test.ts — these cover
// the routing, the guards, and what the loader actually reads out of the DB.

async function createProduct(
  gymId: string, name: string, type: string, billingFrequency: string, amount: number,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, ?, ?, 'EUR', ?, 'active', 'available', 0)`,
    [gymId, name, type, amount, billingFrequency],
  );
  return insertId;
}

async function setPromotionDuration(
  promoId: number, months: { free?: number; paid?: number; bonus?: number; payBeforehand?: number },
): Promise<void> {
  await db.query(
    'UPDATE promotions SET free_months = ?, paid_months = ?, bonus_months = ?, pay_beforehand_months = ? WHERE id = ?',
    [months.free ?? 0, months.paid ?? 0, months.bonus ?? 0, months.payBeforehand ?? 0, promoId],
  );
}

// Applied directly rather than through POST /:id/promotions so a fixture can
// pin `applied_at` to the assignment's start date (the API always stamps now).
async function applyPromotionDirect(gymId: string, umId: number, promoId: number, appliedAt: string): Promise<void> {
  await legacyChildQuery(
    `INSERT INTO user_membership_promotions (gym_id, user_membership_id, promotion_id, applied_by, status, applied_at)
     VALUES (?, ?, ?, ?, 'applied', ?)`,
    [gymId, umId, promoId, TEST_USER_ID, appliedAt],
  );
}

async function grantPeriodicalItem(gymId: string, promoId: number, productId: number, quantity: number): Promise<void> {
  // #896 — a grant carries its own pricing treatment since migration 203, and
  // the column defaults to `no_benefit` (the normal price). `waive` is what a
  // grant meant before the column existed, and what migration 203 backfilled
  // every existing row to, so it is what these cases configure.
  await db.query(
    `INSERT INTO promotion_periodical (gym_id, promotion_id, product_id, quantity, action)
     VALUES (?, ?, ?, ?, 'waive')`,
    [gymId, promoId, productId, quantity],
  );
}

const getSimulation = (gymId: string, memberId: number) =>
  request
    .get(`/user-memberships/member/${memberId}/billing-simulation`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

function sectionOf(body: any, name: string) {
  return body.sections.find((s: any) => s.section === name);
}

describe('GET /user-memberships/member/:memberId/billing-simulation (#629)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UM Billing Simulation Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns 401 without an Authorization header', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .get(`/user-memberships/member/${memberId}/billing-simulation`)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a role with no PAYMENTS access', async () => {
    const gymNoAccess = await createTestGym('UM Simulation No Access Gym');
    await createTestMembership(gymNoAccess, 'trainer_performance');
    const memberId = await createMember(gymNoAccess);
    const res = await getSimulation(gymNoAccess, memberId);
    expect(res.status).toBe(403);
  });

  it('allows a read-only role (accountant) to read the simulation', async () => {
    const gymReadOnly = await createTestGym('UM Simulation Read Only Gym');
    await createTestMembership(gymReadOnly, 'accountant');
    const memberId = await createMember(gymReadOnly);
    const res = await getSimulation(gymReadOnly, memberId);
    expect(res.status).toBe(200);
  });

  it('returns 400 for a member id that is not a positive integer', async () => {
    const res = await request
      .get('/user-memberships/member/abc/billing-simulation')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('returns 404 for a non-existent member', async () => {
    const res = await getSimulation(gymId, 9999999);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a soft-deleted member', async () => {
    const memberId = await createMember(gymId);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [memberId]);
    const res = await getSimulation(gymId, memberId);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a member of another gym', async () => {
    const gymOther = await createTestGym('UM Simulation Other Gym');
    await createTestMembership(gymOther, 'admin', 'other-simulation-user-id');
    const otherMemberId = await createMember(gymOther);
    const res = await getSimulation(gymId, otherMemberId);
    expect(res.status).toBe(404);
  });

  it('reports no active plans for a member with no assignments', async () => {
    const memberId = await createMember(gymId);
    const res = await getSimulation(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(false);
    expect(res.body.sections).toEqual([]);
  });

  it('projects the membership fee from the plan cadence and assignment date', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 75, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(true);
    expect(res.body.start_date).toBe('2026-03-01');
    const monthly = sectionOf(res.body, 'month');
    expect(monthly.events).toHaveLength(1);
    expect(monthly.events[0].date).toBe('2026-03-01');
    expect(monthly.events[0].lines[0].regular_price).toBe(75);
    expect(monthly.events[0].lines[0].actual_charge).toBe(75);
    expect(res.body.total).toBe(75);
  });

  it('uses the plan price window as the regular price, not the assignment snapshot', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    await db.query(
      `INSERT INTO membership_plan_prices (membership_plan_id, gym_id, price, valid_from, valid_to)
       VALUES (?, ?, 90, '2026-01-01', NULL)`,
      [planId, gymId],
    );
    await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 10, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    expect(sectionOf(res.body, 'month').events[0].lines[0].regular_price).toBe(90);
  });

  it('resolves an applied promotion into the actual charge, with its reason', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const promoId = await createPromotion(gymId, planId, `Sim Free ${Date.now()}`);
    await setPromotionDuration(promoId, { free: 2 });
    await applyPromotionDirect(gymId, umId, promoId, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    const monthly = sectionOf(res.body, 'month');
    expect(monthly.events.map((e: any) => e.date)).toEqual(['2026-03-01', '2026-04-01', '2026-05-01']);
    expect(monthly.events.map((e: any) => e.total)).toEqual([0, 0, 100]);
    expect(monthly.events[0].lines[0].benefits[0]).toMatchObject({
      source: 'promotion', action: 'waive', period_status: 'free_promotion',
    });
    expect(res.body.horizon_date).toBe('2026-05-01');
  });

  it('projects a Product granted by a promotion at its own billing frequency', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const promoId = await createPromotion(gymId, planId, `Sim Locker ${Date.now()}`);
    const itemId = await createProduct(gymId, 'Locker Rental', 'service', 'four_weeks', 20);
    await grantPeriodicalItem(gymId, promoId, itemId, 1);
    await applyPromotionDirect(gymId, umId, promoId, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    const fourWeeks = sectionOf(res.body, 'four_weeks');
    expect(fourWeeks.events.map((e: any) => [e.date, e.period_end])).toEqual([
      ['2026-03-01', '2026-03-28'],
      ['2026-03-29', '2026-04-25'],
    ]);
    expect(fourWeeks.events.map((e: any) => e.total)).toEqual([0, 20]);
    expect(fourWeeks.events[0].lines[0]).toMatchObject({ label: 'Locker Rental', product_id: itemId });
  });

  // #631 — Additional Periodic Services are plain items on the assignment, so
  // the simulation must bill them alongside everything else, at the Product
  // Item's own frequency and price, and stop at their effective removal date.
  it('bills an Additional Periodic Service attached to the assignment', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const itemId = await createProduct(gymId, 'Personal Training', 'service', 'month', 30);
    await legacyChildQuery(
      `INSERT INTO member_products_recurrent_snapshot (gym_id, user_membership_id, product_id, quantity, starts_at)
       VALUES (?, ?, ?, 2, '2026-04-01')`,
      [gymId, umId, itemId],
    );

    const res = await getSimulation(gymId, memberId);
    const monthly = sectionOf(res.body, 'month');
    // The service starts a month after the plan, so its first charge extends
    // the horizon past the plan's own first regular charge.
    expect(monthly.events.map((e: any) => [e.date, e.total])).toEqual([
      ['2026-03-01', 100],
      ['2026-04-01', 160],
    ]);
    const serviceLine = monthly.events[1].lines.find((l: any) => l.kind === 'product');
    expect(serviceLine).toMatchObject({
      label: 'Personal Training', product_id: itemId,
      quantity: 2, unit_price: 30, regular_price: 60, actual_charge: 60, benefits: [],
    });
  });

  it('stops billing an Additional Periodic Service after its effective removal date', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const itemId = await createProduct(gymId, 'Locker Rental', 'service', 'month', 20);
    const promoId = await createPromotion(gymId, planId, `Sim Service Free ${Date.now()}`);
    await setPromotionDuration(promoId, { free: 3 });
    await applyPromotionDirect(gymId, umId, promoId, '2026-03-01');
    await legacyChildQuery(
      `INSERT INTO member_products_recurrent_snapshot (gym_id, user_membership_id, product_id, quantity, starts_at, ends_at)
       VALUES (?, ?, ?, 1, '2026-03-01', '2026-04-15')`,
      [gymId, umId, itemId],
    );

    const res = await getSimulation(gymId, memberId);
    const monthly = sectionOf(res.body, 'month');
    // Free months waive the fee; the service bills until its removal date and
    // is gone from the 2026-05-01 event onwards.
    expect(monthly.events.map((e: any) => [e.date, e.total])).toEqual([
      ['2026-03-01', 20],
      ['2026-04-01', 20],
      ['2026-05-01', 0],
      ['2026-06-01', 100],
    ]);
    expect(monthly.events[2].lines.every((l: any) => l.kind === 'membership_fee')).toBe(true);
  });

  it('consolidates every simulated plan of the member into one simulation', async () => {
    const memberId = await createMember(gymId);
    const planA = await createPlan(gymId);
    const planB = await createPlan(gymId);
    await setBillingPolicy(gymId, planA, 1, 'month');
    await setBillingPolicy(gymId, planB, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberId, planA, 'active', 75, '2026-03-01');
    await createUserMembershipWithPrice(gymId, memberId, planB, 'paused', 100, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    const monthly = sectionOf(res.body, 'month');
    expect(monthly.events).toHaveLength(1);
    expect(monthly.events[0].lines).toHaveLength(2);
    expect(monthly.events[0].total).toBe(175);
  });

  it('ignores cancelled and expired assignments', async () => {
    const memberId = await createMember(gymId);
    const cancelledPlan = await createPlan(gymId);
    const expiredPlan = await createPlan(gymId);
    await setBillingPolicy(gymId, cancelledPlan, 1, 'month');
    await setBillingPolicy(gymId, expiredPlan, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberId, cancelledPlan, 'cancelled', 75, '2026-03-01');
    await createUserMembershipWithPrice(gymId, memberId, expiredPlan, 'expired', 75, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    expect(res.body.available).toBe(false);
  });

  it('simulates a paused assignment — it still has charges ahead of it', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberId, planId, 'paused', 75, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    expect(res.body.available).toBe(true);
    expect(res.body.currency).toBe('EUR');
    expect(res.body.truncated).toBe(false);
    expect(sectionOf(res.body, 'month').events[0].total).toBe(75);
  });

  it('ignores a revoked promotion', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const promoId = await createPromotion(gymId, planId, `Sim Revoked ${Date.now()}`);
    await setPromotionDuration(promoId, { free: 3 });
    await applyPromotionDirect(gymId, umId, promoId, '2026-03-01');
    await legacyChildQuery(
      "UPDATE user_membership_promotions SET status = 'revoked', revoked_at = UTC_TIMESTAMP() WHERE user_membership_id = ? AND promotion_id = ?",
      [umId, promoId],
    );

    const res = await getSimulation(gymId, memberId);
    const monthly = sectionOf(res.body, 'month');
    expect(monthly.events).toHaveLength(1);
    expect(monthly.events[0].total).toBe(100);
    expect(monthly.events[0].lines[0].benefits).toEqual([]);
  });

  it('places one-off and session grants in their own sections', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    const umId = await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 100, '2026-03-01');
    const promoId = await createPromotion(gymId, planId, `Sim Grants ${Date.now()}`);
    const feeItem = await createProduct(gymId, 'Registration Fee', 'fee', 'once', 50);
    const sessionItem = await createProduct(gymId, 'Personal Training Class', 'sessions', 'per_session', 30);
    // #896 — `waive` is the treatment that makes a granted item free; the
    // column's own default charges the normal price.
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, action)
       VALUES (?, ?, ?, 1, 'waive')`,
      [gymId, promoId, feeItem],
    );
    await db.query(
      `INSERT INTO promotion_session (gym_id, promotion_id, product_id, quantity, action)
       VALUES (?, ?, ?, 4, 'waive')`,
      [gymId, promoId, sessionItem],
    );
    await applyPromotionDirect(gymId, umId, promoId, '2026-03-01');

    const res = await getSimulation(gymId, memberId);
    const oneOff = sectionOf(res.body, 'one_off');
    expect(oneOff.events[0].lines[0]).toMatchObject({
      label: 'Registration Fee', quantity: 1, regular_price: 50, actual_charge: 0,
    });
    const sessions = sectionOf(res.body, 'session');
    expect(sessions.events[0].lines[0]).toMatchObject({
      label: 'Personal Training Class', quantity: 4, unit_price: 30, regular_price: 120, actual_charge: 0,
    });
  });

  it('scopes the simulation to the requested member', async () => {
    const memberA = await createMember(gymId);
    const memberB = await createMember(gymId);
    const planA = await createPlan(gymId);
    const planB = await createPlan(gymId);
    await setBillingPolicy(gymId, planA, 1, 'month');
    await setBillingPolicy(gymId, planB, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberA, planA, 'active', 40, '2026-03-01');
    await createUserMembershipWithPrice(gymId, memberB, planB, 'active', 55, '2026-03-01');

    const res = await getSimulation(gymId, memberB);
    const monthly = sectionOf(res.body, 'month');
    expect(monthly.events[0].lines).toHaveLength(1);
    expect(monthly.events[0].lines[0].actual_charge).toBe(55);
  });

  it('persists nothing — no billing events are created by the simulation', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId);
    await setBillingPolicy(gymId, planId, 1, 'month');
    await createUserMembershipWithPrice(gymId, memberId, planId, 'active', 75, '2026-03-01');

    const countEvents = async () => {
      const { rows } = await db.query(
        'SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ? AND member_id = ?',
        [gymId, memberId],
      );
      return Number(rows[0].n);
    };
    const before = await countEvents();
    expect((await getSimulation(gymId, memberId)).status).toBe(200);
    expect(await countEvents()).toBe(before);
  });
});
