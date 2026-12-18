// #4645 stage 3: what a Member reads of the money records in the Members App.
// - Every Member reads the Billing Events they pay (recorded payer, the `recordedPayer()`
//   fallback for a row with none) and the Purchases they own, whatever their family or role.
//   Being a beneficiary is not enough.
// - A Viewer also reads the current Family Owner's Billing Events paid after their open grant
//   started and Purchases created since then. Revoking, leaving the family or a new grant each
//   end that period; a new grant never reaches back before itself.
// - Enforced by the API: a document of an event the caller does not read is a 404.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
const stamp = Date.now();
const OWNER = `fva-owner-${stamp}`;
const VIEWER = `fva-viewer-${stamp}`;
const CHILD = `fva-child-${stamp}`;
const ADMIN = `fva-admin-${stamp}`;
let owner: number;
let viewer: number;
let child: number;

// Billing Events
let childPlanPaidByOwner: number; // beneficiary: child, payer: owner, paid 3h ago
let childOwnCharge: number; // beneficiary and payer: child
let legacyOwnerEvent: number; // no recorded payer, beneficiary: owner (pre-migration-345 row)
let ownerPaidBeforeGrant: number; // payer: owner, paid 3h ago
let ownerPaidAfterGrant: number; // payer: owner, paid 1h ago
let ownerPending: number; // payer: owner, not paid yet
// Purchases
let ownerPurchaseBefore: number; // created 3h ago
let ownerPurchaseAfter: number; // created 1h ago
let childPurchase: number;

function as(clerk: string) {
  vi.mocked(verifyToken).mockResolvedValue({ sub: clerk } as any);
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return {
    get: (path: string) => auth(request.get(path)),
    put: (path: string, body: unknown) => auth(request.put(path)).send(body),
    del: (path: string) => auth(request.delete(path)),
  };
}

async function member(name: string, clerk: string): Promise<number> {
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${clerk}@test.com`, clerk]);
  return insertId as number;
}

async function event(beneficiary: number, payer: number | null, amount: number, paidHoursAgo: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, payer_member_id, event_type, amount, source, receipt_number)
     VALUES (?, ?, ?, 'product_purchase', ?, 'system', ?)`,
    [gymId, beneficiary, payer, amount, `R-${stamp}-${amount}`]);
  if (paidHoursAgo != null) {
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, payer_member_id, amount, currency, billing_event_id, status, provider,
                                     source, method, transaction_type, completed_at)
       VALUES (?, ?, ?, ?, 'EUR', ?, 'completed', 'monei', 'admin', 'provider', 'payment', UTC_TIMESTAMP() - INTERVAL ? HOUR)`,
      [gymId, beneficiary, payer, amount, insertId, paidHoursAgo]);
  }
  return insertId as number;
}

async function purchase(ownerId: number, createdHoursAgo: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO purchases (gym_id, owner_member_id, status, created_at)
     VALUES (?, ?, 'completed', UTC_TIMESTAMP() - INTERVAL ? HOUR)`, [gymId, ownerId, createdHoursAgo]);
  return insertId as number;
}

const amounts = (res: any) => res.body.items.map((e: any) => Number(e.amount)).sort((a: number, b: number) => a - b);
const ids = (res: any) => res.body.items.map((e: any) => Number(e.id));

/** Moves the Viewer's open grant two hours back, between the "3h ago" and "1h ago" records. */
async function backdateOpenGrant(): Promise<void> {
  await db.query(
    'UPDATE family_viewer_grants SET granted_at = UTC_TIMESTAMP() - INTERVAL 2 HOUR WHERE gym_id = ? AND member_id = ? AND revoked_at IS NULL',
    [gymId, viewer]);
}

beforeAll(async () => {
  gymId = await createTestGym('Viewer Financial Access Gym');
  owner = await member('Owner', OWNER);
  viewer = await member('Viewer', VIEWER);
  child = await member('Child', CHILD);
  await createTestMembership(gymId, 'admin', ADMIN);
  await createTestFamily(gymId, owner, [viewer, child]);

  childPlanPaidByOwner = await event(child, owner, 11, 3);
  childOwnCharge = await event(child, child, 12, null);
  legacyOwnerEvent = await event(owner, null, 13, 3);
  ownerPaidBeforeGrant = await event(owner, owner, 14, 3);
  ownerPaidAfterGrant = await event(owner, owner, 15, 1);
  ownerPending = await event(owner, owner, 16, null);

  ownerPurchaseBefore = await purchase(owner, 3);
  ownerPurchaseAfter = await purchase(owner, 1);
  childPurchase = await purchase(child, 1);
});

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('Members App financial access by payer, owner and Viewer grant period (#4645 stage 3)', () => {
  it('a Member reads what they pay and own, not what they only benefit from', async () => {
    const me = await as(CHILD).get('/me/membership');
    expect(me.body.can_view_payments).toBe(true);
    expect(me.body.payments_owner_name).toBeNull();
    expect(me.body.payments_viewer_since).toBeNull();

    const events = await as(CHILD).get('/me/billing-events');
    expect(events.status).toBe(200);
    expect(ids(events)).toEqual([childOwnCharge]);
    expect(events.body.total).toBe(1);
    expect(events.body.items[0].payer).toEqual({ id: child, name: 'Child' });

    const purchases = await as(CHILD).get('/me/purchase-history');
    expect(purchases.status).toBe(200);
    expect(ids(purchases)).toEqual([childPurchase]);
  });

  it('the Family Owner reads every event they pay, a beneficiary\'s plan and a legacy row included', async () => {
    const events = await as(OWNER).get('/me/billing-events');
    expect(amounts(events)).toEqual([11, 13, 14, 15, 16]);
    expect(events.body.items.find((e: any) => Number(e.id) === childPlanPaidByOwner).payer).toEqual({ id: owner, name: 'Owner' });
    expect(ids(await as(OWNER).get('/me/purchase-history')).sort()).toEqual([ownerPurchaseBefore, ownerPurchaseAfter].sort());
  });

  it('a Viewer reads the owner\'s records only from the start of the grant, by payment date', async () => {
    expect((await as(OWNER).put(`/me/family/members/${viewer}/viewer`, { is_viewer: true })).status).toBe(200);
    await backdateOpenGrant();

    const me = await as(VIEWER).get('/me/membership');
    expect(me.body.payments_owner_name).toBe('Owner');
    expect(typeof me.body.payments_viewer_since).toBe('string');

    // Paid one hour ago: after the grant. Paid three hours ago (the legacy and child's ones too) and
    // the unpaid one: not.
    const events = await as(VIEWER).get('/me/billing-events');
    expect(ids(events)).toEqual([ownerPaidAfterGrant]);
    expect(events.body.total).toBe(1);
    expect(ids(await as(VIEWER).get('/me/billing-events/past'))).not.toContain(ownerPaidBeforeGrant);

    const purchases = await as(VIEWER).get('/me/purchase-history');
    expect(ids(purchases)).toEqual([ownerPurchaseAfter]);
    expect(purchases.body.items[0].can_pay).toBe(false);
  });

  it('a Viewer cannot reach an owner\'s document from before the grant by naming it', async () => {
    expect((await as(VIEWER).get(`/me/receipts/${ownerPaidBeforeGrant}`)).status).toBe(404);
    expect((await as(VIEWER).get(`/me/receipts/${ownerPending}`)).status).toBe(404);
    expect((await as(CHILD).get(`/me/receipts/${childPlanPaidByOwner}`)).status).toBe(404);
    // Query parameters name nobody.
    expect(ids(await as(CHILD).get(`/me/billing-events?member_id=${owner}`))).toEqual([childOwnCharge]);
    expect(ids(await as(CHILD).get(`/me/purchase-history?owner_member_id=${owner}`))).toEqual([childPurchase]);
  });

  it('revoking ends the access; a new grant starts a new period that does not reach back', async () => {
    expect((await as(OWNER).put(`/me/family/members/${viewer}/viewer`, { is_viewer: false })).status).toBe(200);
    expect(ids(await as(VIEWER).get('/me/billing-events'))).toEqual([]);
    expect(ids(await as(VIEWER).get('/me/purchase-history'))).toEqual([]);
    expect((await as(VIEWER).get('/me/membership')).body.payments_viewer_since).toBeNull();

    expect((await as(OWNER).put(`/me/family/members/${viewer}/viewer`, { is_viewer: true })).status).toBe(200);
    // Granted now: the one-hour-old payment and purchase predate it.
    expect(ids(await as(VIEWER).get('/me/billing-events'))).toEqual([]);
    expect(ids(await as(VIEWER).get('/me/purchase-history'))).toEqual([]);

    const { rows } = await db.query<any>(
      'SELECT revoked_at FROM family_viewer_grants WHERE gym_id = ? AND member_id = ? ORDER BY id', [gymId, viewer]);
    expect(rows).toHaveLength(2);
    expect(rows[0].revoked_at).not.toBeNull();
    expect(rows[1].revoked_at).toBeNull();
  });

  it('leaving the family ends the Viewer access and keeps the member\'s own records', async () => {
    await backdateOpenGrant();
    expect(ids(await as(VIEWER).get('/me/billing-events'))).toEqual([ownerPaidAfterGrant]);

    const viewerOwn = await event(viewer, viewer, 17, 1);
    const removed = await as(ADMIN).del(`/members/${owner}/family/members/${viewer}`);
    expect(removed.status).toBe(200);
    expect(ids(await as(VIEWER).get('/me/billing-events'))).toEqual([viewerOwn]);
    expect(ids(await as(VIEWER).get('/me/purchase-history'))).toEqual([]);

    const { rows } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM family_viewer_grants WHERE gym_id = ? AND member_id = ? AND revoked_at IS NULL', [gymId, viewer]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('a Viewer who becomes owner has their grant closed and reads as the payer', async () => {
    expect((await as(OWNER).put(`/me/family/members/${child}/viewer`, { is_viewer: true })).status).toBe(200);
    const change = await as(ADMIN).put(`/members/${owner}/family/owner`, { member_id: child });
    expect(change.status).toBe(200);
    const { rows } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM family_viewer_grants WHERE gym_id = ? AND member_id = ? AND revoked_at IS NULL', [gymId, child]);
    expect(Number(rows[0].n)).toBe(0);
    // The former owner keeps reading what they paid.
    expect(amounts(await as(OWNER).get('/me/billing-events'))).toEqual([11, 13, 14, 15, 16]);
  });
});
