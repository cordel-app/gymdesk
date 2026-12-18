// #4309: the Family Owner gives another family member the Viewer role from Members App →
// Family. A Viewer reads the owner's Payments and Purchases (since #4645 stage 3: from the
// start of the grant) and gains no purchase or payment right; a family member who is not a
// Viewer reads only their own, another family's member is out of reach, and only the owner
// manages the role.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
const stamp = Date.now();
const OWNER = `fam-view-owner-${stamp}`;
const PARENT = `fam-view-parent-${stamp}`;
const CHILD = `fam-view-child-${stamp}`;
const STRANGER = `fam-view-stranger-${stamp}`;
const ADMIN = `fam-view-admin-${stamp}`;
let owner: number;
let parent: number;
let child: number;
let stranger: number;
let ownerPurchase: number;

function as(clerk: string) {
  vi.mocked(verifyToken).mockResolvedValue({ sub: clerk } as any);
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return {
    get: (path: string) => auth(request.get(path)),
    put: (path: string, body: unknown) => auth(request.put(path)).send(body),
    post: (path: string, body: unknown = {}) => auth(request.post(path)).send(body),
  };
}

async function member(name: string, clerk: string): Promise<number> {
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${clerk}@test.com`, clerk]);
  return insertId as number;
}

beforeAll(async () => {
  gymId = await createTestGym('Family Viewer Gym');
  owner = await member('Owner', OWNER);
  parent = await member('Parent', PARENT);
  child = await member('Child', CHILD);
  stranger = await member('Stranger', STRANGER);
  await createTestMembership(gymId, 'admin', ADMIN);
  await createTestFamily(gymId, owner, [parent, child]);
  await createTestFamily(gymId, stranger);
});

/** #4645 stage 3: an owner's payment and purchase made after the Viewer's grant started. */
async function ownerRecordsAfterGrant(): Promise<void> {
  await db.query(
    'UPDATE family_viewer_grants SET granted_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE gym_id = ? AND revoked_at IS NULL', [gymId]);
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, amount, source)
     VALUES (?, ?, 'product_purchase', 7.00, 'system')`, [gymId, owner]);
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method, completed_at)
     VALUES (?, ?, 7.00, 'EUR', ?, 'completed', 'monei', 'admin', 'provider', UTC_TIMESTAMP())`, [gymId, owner, eventId]);
  const { insertId } = await db.query(
    "INSERT INTO purchases (gym_id, owner_member_id, status) VALUES (?, ?, 'pending_payment')", [gymId, owner]);
  ownerPurchase = insertId as number;
}

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('Family Viewer role (#4309)', () => {
  it('lists the family with no Viewer and lets only the owner manage the role', async () => {
    const mine = await as(OWNER).get('/me/family');
    expect(mine.status).toBe(200);
    expect(mine.body.can_manage_viewers).toBe(true);
    expect(mine.body.members.every((m: any) => m.is_viewer === false)).toBe(true);
    expect((await as(PARENT).get('/me/family')).body.can_manage_viewers).toBe(false);
  });

  it('refuses a non-owner, another family\'s member, the owner and a malformed body', async () => {
    const byParent = await as(PARENT).put(`/me/family/members/${child}/viewer`, { is_viewer: true });
    expect(byParent.status).toBe(403);
    expect(byParent.body.error).toBe('family_owner_only');
    expect((await as(OWNER).put(`/me/family/members/${stranger}/viewer`, { is_viewer: true })).status).toBe(404);
    expect((await as(OWNER).put(`/me/family/members/${owner}/viewer`, { is_viewer: true })).status).toBe(400);
    expect((await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: 'yes' })).status).toBe(400);
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM family_members WHERE gym_id = ? AND is_viewer = 1', [gymId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('a family member who is not a Viewer reads only their own Payments and Purchases (#4645 stage 3)', async () => {
    expect((await as(PARENT).get('/me/membership')).body.can_view_payments).toBe(true);
    for (const path of ['/me/billing-events', '/me/purchase-history']) {
      const res = await as(PARENT).get(path);
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([]);
    }
    expect((await as(PARENT).get('/me/billing-event-forecast')).status).toBe(403);
  });

  it('the owner grants the Viewer role; the Viewer reads the owner\'s Payments and Purchases', async () => {
    const grant = await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: true });
    expect(grant.status).toBe(200);
    expect(grant.body).toEqual({ member_id: parent, is_viewer: true });
    await ownerRecordsAfterGrant();
    const family = await as(OWNER).get('/me/family');
    expect(family.body.members.find((m: any) => m.member_id === parent).is_viewer).toBe(true);

    const me = await as(PARENT).get('/me/membership');
    expect(me.body.can_view_payments).toBe(true);
    expect(me.body.can_add_plans_and_products).toBe(false);
    expect(me.body.payments_owner_name).toBe('Owner');

    const events = await as(PARENT).get('/me/billing-events');
    expect(events.status).toBe(200);
    expect(events.body.items).toHaveLength(1);
    expect(Number(events.body.items[0].amount)).toBe(7);
    expect((await as(PARENT).get('/me/billing-event-forecast')).status).toBe(200);

    const purchases = await as(PARENT).get('/me/purchase-history');
    expect(purchases.status).toBe(200);
    const shown = purchases.body.items.find((p: any) => p.id === ownerPurchase);
    expect(shown).toBeTruthy();
    expect(shown.can_pay).toBe(false);
    expect(shown.can_cancel).toBe(false);

    // The child, who is not a Viewer, reads none of the owner's.
    expect((await as(CHILD).get('/me/billing-events')).body.items).toEqual([]);
    // The owner's own view is unchanged.
    expect((await as(OWNER).get('/me/membership')).body.payments_owner_name).toBeNull();
  });

  it('a Viewer cannot pay or cancel the owner\'s purchase, nor add for the family', async () => {
    expect((await as(PARENT).post(`/me/purchase-history/${ownerPurchase}/pay`)).status).toBe(404);
    expect((await as(PARENT).post(`/me/purchase-history/${ownerPurchase}/cancel`)).status).toBe(404);
    const add = await as(PARENT).post('/me/product-sets/draft');
    expect(add.status).toBe(403);
    expect(add.body.error).toBe('family_owner_only');
    const { rows } = await db.query<any>('SELECT status FROM purchases WHERE id = ?', [ownerPurchase]);
    expect(rows[0].status).toBe('pending_payment');
  });

  it('removing the role ends the access, and a new owner is never a Viewer', async () => {
    expect((await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: false })).status).toBe(200);
    expect((await as(PARENT).get('/me/billing-events')).body.items).toEqual([]);

    await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: true });
    const change = await as(ADMIN).put(`/members/${owner}/family/owner`, { member_id: parent });
    expect(change.status).toBe(200);
    const family = await as(PARENT).get('/me/family');
    expect(family.body.members.find((m: any) => m.member_id === parent)).toMatchObject({ is_owner: true, is_viewer: false });
  });
});
