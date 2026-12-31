// #1122 §1–§6 — the Members App's Add Plan.
//
// `GET /me/membership-plans` lists the plans a member may choose with the
// Promotions compatible with each; `POST /me/membership-plans/:id/assign`
// writes the member's own Draft and applies the chosen Promotions with their
// snapshots — and nothing else (#2743): no Payment Request, no Billing Event,
// no checkout. Payment starts only when the member commits the Draft through
// its own Save & Pay (`POST /me/product-sets/:id/save-and-pay`), or, owing
// nothing, its free activation.

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { settlePaymentRequest } from '../api/payment-settlement';
import { commitCharge } from '../api/product-set-checkout';

// The provider is stubbed so no HTTP reaches Monei (#1288: Save & Pay now
// creates the hosted-page payment request itself).
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    // The real provider still verifies the webhook signature (#1325 PR 3a's
    // end-to-end case); only the call that would reach Monei is stubbed.
    getPaymentProvider: () => {
      let real: object = {};
      try { real = mod.getPaymentProvider(); } catch { /* no provider configured: only createPaymentRequest is needed */ }
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (params: { orderId: string }) => ({
          providerOrderId: `monei-${params.orderId}`, checkoutUrl: 'https://pay.test/x',
        }),
      });
    },
  };
});
import {
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
  TEST_AUTH_HEADER, proratedToNextFirst, activateTestAssignment, createTestDraftAssignment, snapshotTestAssignment, legacyChildQuery,
} from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function createMember(): Promise<{ id: number; userId: string }> {
  const userId = `mmp-member-${uniq()}`;
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'MMP Member', `${userId}@test.com`, userId],
  );
  await createTestMembership(gymId, 'member', userId);
  return { id: insertId, userId };
}

function asMember(userId: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
}
// `/me/product-sets` is mounted behind `requireAuth()` and `tenantContext`, which
// each verify the token.
function asMemberTwice(userId: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any).mockResolvedValueOnce({ sub: userId } as any);
}

async function createPlan(opts: { price?: number | null; enrollment?: string; lifecycle?: string } = {}): Promise<number> {
  const { price = 40, enrollment = 'public', lifecycle = 'active' } = opts;
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, ?, ?, '1')`,
    [gymId, `MMP Plan ${uniq()}`, lifecycle, enrollment],
  );
  if (price != null) {
    await db.query(
      `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
       VALUES (?, ?, ?, '2020-01-01', 'active')`,
      [gymId, insertId, price],
    );
  }
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gymId, insertId],
  );
  return insertId;
}

async function createPromotion(planId: number, opts: {
  action?: string; value?: number | null; durationMonths?: number | null;
  newMembersOnly?: boolean; appliesTo?: string; enabled?: boolean;
} = {}): Promise<number> {
  const { action = 'percentage_discount', value = 50, durationMonths = 3, newMembersOnly = false, appliesTo = 'membership_plan', enabled = true } = opts;
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                             only_applicable_for_new_members, paid_months, applies_to)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, ?, 12, ?)`,
    [gymId, `MMP Promo ${uniq()}`, newMembersOnly ? 1 : 0, appliesTo],
  );
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId],
  );
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, insertId, durationMonths, enabled ? 1 : 0, action, value],
  );
  return insertId;
}

const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const list = (userId: string) => { asMember(userId); return request.get('/me/membership-plans').set(h()); };
const assign = (userId: string, planId: number, body: Record<string, unknown> = {}) => {
  asMember(userId); return request.post(`/me/membership-plans/${planId}/assign`).set(h()).send(body);
};
const pay = (userId: string, setId: number) => {
  asMemberTwice(userId); return request.post(`/me/product-sets/${setId}/save-and-pay`).set(h()).send({});
};

async function moneyRowsOf(setId: number): Promise<{ events: number; requests: number }> {
  const { rows: ev } = await db.query<any>('SELECT COUNT(*) AS n FROM billing_events WHERE product_set_id = ?', [setId]);
  const { rows: pr } = await db.query<any>(
    'SELECT COUNT(*) AS n FROM payment_requests pr JOIN billing_events be ON be.id = pr.billing_event_id WHERE be.product_set_id = ?', [setId]);
  return { events: Number(ev[0].n), requests: Number(pr[0].n) };
}

async function status(umId: number): Promise<string> {
  const { rows } = await db.query<{ status: string }>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
  return rows[0].status;
}

beforeAll(async () => {
  gymId = await createTestGym('MMP Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /me/membership-plans', () => {
  it('lists the active public plans with their price and cadence, and the Promotions compatible with each', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 40 });
    await createPlan({ enrollment: 'staff_only' });
    await createPlan({ lifecycle: 'draft' });
    const promoId = await createPromotion(planId, { action: 'percentage_discount', value: 50, durationMonths: 3 });
    await createPromotion(planId, { action: 'no_benefit', value: null }); // nothing to offer
    await createPromotion(planId, { appliesTo: 'product' });               // about a Product
    await createPromotion(planId, { enabled: false });                     // benefit switched off

    const res = await list(member.userId);
    expect(res.status).toBe(200);
    const plan = res.body.plans.find((p: any) => p.id === planId);
    expect(plan).toBeTruthy();
    expect(res.body.plans.map((p: any) => p.id)).toEqual([planId]);
    expect(plan.price_incl_tax).toBe(40);
    expect(plan.billing_interval).toBe(1);
    expect(plan.billing_unit).toBe('month');
    expect(plan.promotions.map((p: any) => p.id)).toEqual([promoId]);
    expect(plan.promotions[0].benefit).toEqual({ action: 'percentage_discount', value: 50 });
    expect(plan.promotions[0].duration_months).toBe(3);
    expect(plan.promotions[0].final_price_incl_tax).toBe(20);
    // #4160: no picture stored reads null, so the card draws its placeholder.
    expect(plan.promotions[0].image_url).toBeNull();
    expect(plan.promotions[0].image_full_url).toBeNull();
  });

  it('reports each Promotion\'s own picture and description for the Add Plan card (#4160)', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 30 });
    const promoId = await createPromotion(planId);
    await db.query(
      'UPDATE promotions SET description = ?, image_url = ?, image_thumbnail_url = ? WHERE id = ?',
      ['Half price for three months', 'https://cdn.test/p.webp', 'https://cdn.test/p-thumbnail.webp', promoId],
    );
    const res = await list(member.userId);
    expect(res.status).toBe(200);
    const promo = res.body.plans.find((p: any) => p.id === planId).promotions.find((p: any) => p.id === promoId);
    expect(promo.image_url).toBe('https://cdn.test/p-thumbnail.webp');
    expect(promo.image_full_url).toBe('https://cdn.test/p.webp');
    expect(promo.description).toBe('Half price for three months');
  });

  it('hides a new-members-only Promotion from a member who holds a live plan', async () => {
    const member = await createMember();
    const livePlan = await createPlan({ price: null });
    const { insertId: liveId } = await testAssignmentWrite(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at) VALUES (?, ?, ?, 'active', CURDATE())`,
      [gymId, member.id, livePlan],
    );
    await snapshotTestAssignment(Number(liveId));
    const planId = await createPlan({ price: 40 });
    const everyone = await createPromotion(planId, { newMembersOnly: false });
    await createPromotion(planId, { newMembersOnly: true });
    const res = await list(member.userId);
    const plan = res.body.plans.find((p: any) => p.id === planId);
    expect(plan.promotions.map((p: any) => p.id)).toEqual([everyone]);
    expect(res.body.is_new_member).toBe(false);
  });
});

describe('POST /me/membership-plans/:id/assign', () => {
  it('writes the member\'s own Draft with the Promotion and its snapshot, and starts no payment (#2743)', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 40 });
    const promoId = await createPromotion(planId, { action: 'percentage_discount', value: 50 });
    const res = await assign(member.userId, planId, { promotion_ids: [promoId] });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    // The figure the Draft's Save & Pay will charge, reported before paying.
    expect(Number(res.body.membership_fee)).toBe(proratedToNextFirst(20));
    expect(res.body.payment_required).toBe(true);
    expect(res.body.promotion_ids).toEqual([promoId]);
    expect(res.body.checkout_url).toBeUndefined();

    // #1325 PR 3a: the member's plan is a ProductSet version, with the plan frozen
    // beside it and the Promotion applied (by reference until the Draft is confirmed).
    const { rows: ps } = await db.query<any>(
      'SELECT owner_member_id, created_by, status FROM product_sets WHERE id = ?', [res.body.id]);
    expect(ps[0].owner_member_id).toBe(member.id);
    expect(ps[0].created_by).toBe('MMP Member');
    expect(ps[0].status).toBe('in_cart');
    const { rows: snap } = await db.query<any>(
      'SELECT membership_plan_id, membership_fee_price FROM plan_snapshots WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)', [res.body.id]);
    expect(snap.map((s: any) => s.membership_plan_id)).toEqual([planId]);
    expect(Number(snap[0].membership_fee_price)).toBe(40);
    const { rows: apps } = await legacyChildQuery(
      "SELECT promotion_id, status, snapshot FROM user_membership_promotions WHERE product_set_id = ? AND status = 'applied'", [res.body.id],
    );
    expect(apps.map((a: any) => a.promotion_id)).toEqual([promoId]);
    // #2833: the Draft holds a reference only; the snapshot is taken at Save & Pay.
    expect(apps[0].snapshot).toBeNull();
    // No Billing Event, no Payment Request, no assignment.
    expect(await moneyRowsOf(res.body.id)).toEqual({ events: 0, requests: 0 });
    const { rows: um } = await db.query<any>(`SELECT id FROM ${TEST_ASSIGNMENTS} um WHERE member_id = ?`, [member.id]);
    expect(um).toHaveLength(0);

    // The Draft is listed as the member's own version; nothing awaits payment yet.
    asMemberTwice(member.userId);
    const sets = await request.get('/me/product-sets').set(h());
    expect(sets.body.map((r: any) => [r.id, r.status])).toContainEqual([res.body.id, 'in_cart']);
    asMember(member.userId);
    const me = await request.get('/me/membership').set(h());
    expect(me.body.membership).toBeNull();
    expect(me.body.pending_membership).toBeNull();

    // Pay: only now is the version Pending Payment, at the same figure.
    const paid = await pay(member.userId, res.body.id);
    expect(paid.status).toBe(201);
    expect(Number(paid.body.amount)).toBe(proratedToNextFirst(20));
    asMember(member.userId);
    const after = await request.get('/me/membership').set(h());
    expect(after.body.pending_membership.id).toBe(res.body.id);
    expect(Number(after.body.pending_membership.membership_fee)).toBe(proratedToNextFirst(20));
  });

  it('leaves a plan that owes nothing a Draft until the member confirms it', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 40 });
    const waive = await createPromotion(planId, { action: 'waive', value: null, durationMonths: 2 });
    const res = await assign(member.userId, planId, { promotion_ids: [waive] });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    expect(res.body.payment_required).toBe(false);
    asMemberTwice(member.userId);
    const activated = await request.post(`/me/product-sets/${res.body.id}/activate`).set(h()).send({});
    expect(activated.status).toBe(200);
    const { rows } = await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [res.body.id]);
    expect(rows[0].status).toBe('active');
  });

  it('refuses a plan that is not public, a Promotion that does not target the plan, and one about a Product', async () => {
    const member = await createMember();
    expect((await assign(member.userId, await createPlan({ enrollment: 'staff_only' }))).status).toBe(400);
    const planId = await createPlan({ price: 40 });
    const other = await createPlan({ price: 40 });
    const foreignPromo = await createPromotion(other);
    expect((await assign(member.userId, planId, { promotion_ids: [foreignPromo] })).status).toBe(400);
    const productPromo = await createPromotion(planId, { appliesTo: 'product' });
    expect((await assign(member.userId, planId, { promotion_ids: [productPromo] })).status).toBe(400);
    expect((await assign(member.userId, planId, { promotion_ids: 'x' })).status).toBe(400);
  });

  it('adds a plan beside the one a member holds, in their own cart, and replaces nothing (#3312)', async () => {
    const member = await createMember();
    const livePlan = await createPlan({ price: null });
    // #2125 M6b-9: the check reads the assignment's plan snapshot, so the plan is assigned for real.
    const liveId = await createTestDraftAssignment(gymId, member.id, livePlan, { startsAt: '2026-01-01' });
    await activateTestAssignment(gymId, liveId);
    const planId = await createPlan({ price: 40 });
    const added = await assign(member.userId, planId);
    expect(added.status).toBe(201);
    expect(added.body.status).toBe('in_cart');
    // The same plan again is another instance in the same cart, never a second cart.
    const again = await assign(member.userId, planId);
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(added.body.id);
    const { rows: carts } = await db.query<any>(
      `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, member.id]);
    expect(carts).toHaveLength(1);
    const { rows: plans } = await db.query<any>(
      `SELECT s.membership_plan_id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? ORDER BY j.id`, [added.body.id]);
    // The running plan is carried, and the new one is in the cart twice.
    expect(plans.map((p: any) => Number(p.membership_plan_id))).toEqual([livePlan, planId, planId]);
    expect(await status(liveId)).toBe('active');
  });

  it('Pay writes the initial pending Billing Event and its payment request once, and a plan or click during the payment is refused', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 40 });
    const res = await assign(member.userId, planId);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    // #3312: a repeated Choose this plan joins the same cart; it never opens a second one.
    const { rows: drafts } = await db.query<any>('SELECT id FROM product_sets WHERE owner_member_id = ?', [member.id]);
    expect(drafts).toHaveLength(1);

    const paid = await pay(member.userId, res.body.id);
    expect(paid.status).toBe(201);
    expect(paid.body.status).toBe('pending_payment');
    expect(paid.body.checkout_url).toContain('/checkout?token=');
    const { rows } = await db.query<any>(
      `SELECT be.event_type, be.amount, pr.status AS pr_status, pr.billing_event_id
         FROM billing_events be JOIN payment_requests pr ON pr.billing_event_id = be.id
        WHERE be.id = ?`, [paid.body.billing_event_id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe('payment_recorded');
    expect(rows[0].pr_status).toBe('pending');
    expect(Number(rows[0].amount)).toBe(proratedToNextFirst(40));

    // A second Pay click is refused and writes nothing more.
    const twice = await pay(member.userId, res.body.id);
    expect(twice.status).toBe(409);
    expect(await moneyRowsOf(res.body.id)).toEqual({ events: 1, requests: 1 });

    const third = await assign(member.userId, await createPlan({ price: 40 }));
    expect(third.status).toBe(409);
    expect(third.body.error).toBe('plan_pending_payment');
  });
});

// ─── The paid plan reaches the member's own page (#1325 PR 3a) ───────────────

import crypto from 'crypto';
import { testAssignmentWrite } from './assignmentFixture';

describe('a ProductSet plan paid through the webhook is the member\'s plan', () => {
  const SECRET = 'mmp-productset-webhook';
  beforeAll(() => {
    process.env.MONEI_API_KEY = 'test-api-key';
    process.env.MONEI_WEBHOOK_SECRET = SECRET;
  });
  afterAll(() => {
    delete process.env.MONEI_API_KEY;
    delete process.env.MONEI_WEBHOOK_SECRET;
  });

  it('Pay now reaches a pending set, and the webhook makes it the member\'s current plan', async () => {
    const member = await createMember();
    const planId = await createPlan({ price: 40 });
    const res = await assign(member.userId, planId);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_cart');
    const paid = await pay(member.userId, res.body.id);
    expect(paid.status).toBe(201);

    // Before payment: pending, not current.
    asMember(member.userId);
    const before = await request.get('/me/membership').set(h());
    expect(before.body.membership).toBeNull();
    expect(Number(before.body.pending_membership.membership_fee)).toBe(proratedToNextFirst(40));

    // Pay now on a pending set is a new attempt on the same initial event once the first page was
    // opened (#4121: an unopened one is handed back instead).
    await db.query('UPDATE payment_requests SET page_token = NULL WHERE billing_event_id = ?', [paid.body.billing_event_id]);
    asMember(member.userId);
    const payNow = await request.post('/me/payment-requests').set(h()).send({});
    expect(payNow.status).toBe(201);
    const { rows: attempts } = await db.query<any>(
      'SELECT attempt, provider_order FROM payment_requests WHERE billing_event_id = ? ORDER BY attempt', [paid.body.billing_event_id]);
    expect(attempts.map((a: any) => a.attempt)).toEqual([1, 2]);

    const raw = JSON.stringify({
      id: 'evt_1', type: 'charge.succeeded', objectId: 'ch_1', objectType: 'charge',
      object: { id: 'ch_1', orderId: attempts[1].provider_order, status: 'SUCCEEDED' },
    });
    const t = String(Math.floor(Date.now() / 1000));
    const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    const hook = await request.post('/webhooks/payment')
      .set({ 'monei-signature': `t=${t},v1=${v1}`, 'Content-Type': 'application/json' }).send(raw);
    expect(hook.status).toBe(200);

    asMember(member.userId);
    const after = await request.get('/me/membership').set(h());
    expect(after.body.pending_membership).toBeNull();
    expect(after.body.membership).not.toBeNull();
    expect(Number(after.body.membership.membership_fee)).toBe(40);
  });
});

// ─── Naming the plan of a pending checkout pays the whole checkout ───────────

describe('POST /me/payment-requests naming the plan of a pending ProductSet', () => {
  const payNow = (userId: string, body: Record<string, unknown>) => {
    asMember(userId); return request.post('/me/payment-requests').set(h()).send(body);
  };
  const requestRow = async (id: number) => {
    const { rows } = await db.query<any>(
      `SELECT pr.amount, pr.billing_event_id, pr.attempt, be.amount AS event_amount, be.product_set_id
         FROM payment_requests pr LEFT JOIN billing_events be ON be.id = pr.billing_event_id WHERE pr.id = ?`, [id]);
    return rows[0];
  };
  /** A cart staff filled with two plans (40 and 700) and moved to Pending Payment for the member to pay. */
  const staffPendingCart = async () => {
    const member = await createMember();
    const covered = await createMember();
    const { insertId: familyId } = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1), (?, ?, ?, 0)',
      [gymId, familyId, member.id, gymId, familyId, covered.id]);
    const add = async (price: number, beneficiary: number) => {
      const res = await request.post(`/membership-plans/${await createPlan({ price })}/assign`).set(h()).send({
        owner_member_id: member.id, beneficiary_member_ids: [beneficiary],
        starts_at: new Date().toISOString().slice(0, 10), promotion_ids: [],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return Number(res.body.id);
    };
    const first = await add(40, member.id);
    const second = await add(700, covered.id);
    const saved = await request.post(`/user-memberships/${first}/save-and-pay`).set(h()).send({});
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect([await status(first), await status(second)]).toEqual(['pending_payment', 'pending_payment']);
    const { rows } = await db.query<any>(
      "SELECT * FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'pending_payment'", [gymId, member.id]);
    expect(rows).toHaveLength(1);
    const owed = (await commitCharge(gymId, rows[0])).charge!.amount;
    expect(owed).toBeCloseTo(proratedToNextFirst(40) + proratedToNextFirst(700), 2);
    return { member, first, second, setId: Number(rows[0].id), owed };
  };

  it('asks for everything the checkout owes, not the named plan alone', async () => {
    const { member, first, setId, owed } = await staffPendingCart();
    const res = await payNow(member.userId, { user_membership_id: first });
    expect(res.status).toBe(201);
    const row = await requestRow(res.body.id);
    expect(Number(row.amount)).toBe(owed);
    expect(Number(row.product_set_id)).toBe(setId);
    expect(Number(row.event_amount)).toBe(owed);
  });

  it('asks for what the initial Billing Event owes once the member already started to pay', async () => {
    const { member, second, owed } = await staffPendingCart();
    const opened = await payNow(member.userId, {});
    expect(opened.status).toBe(201);
    const eventId = Number((await requestRow(opened.body.id)).billing_event_id);
    // The first hosted page was opened, so this is a new attempt on the same event.
    await db.query('UPDATE payment_requests SET page_token = NULL WHERE id = ?', [opened.body.id]);

    const res = await payNow(member.userId, { user_membership_id: second });
    expect(res.status).toBe(201);
    const row = await requestRow(res.body.id);
    expect(Number(row.billing_event_id)).toBe(eventId);
    expect(Number(row.amount)).toBe(owed);
    expect(Number(row.attempt)).toBe(2);
  });

  it('answers 409 when staff cancelled the payment of that checkout', async () => {
    const { member, first } = await staffPendingCart();
    const opened = await payNow(member.userId, {});
    const eventId = Number((await requestRow(opened.body.id)).billing_event_id);
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [eventId]);

    const res = await payNow(member.userId, { user_membership_id: first });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('billing_event_cancelled');
  });

  it('answers 404 for the pending plan of another member', async () => {
    const other = await staffPendingCart();
    const { member } = await staffPendingCart();
    const res = await payNow(member.userId, { user_membership_id: other.first });
    expect(res.status).toBe(404);
  });

  it('settles the whole checkout, so every plan it activates has been paid for', async () => {
    const { member, first, second, owed } = await staffPendingCart();
    const res = await payNow(member.userId, { user_membership_id: first });
    expect(res.status).toBe(201);
    const { rows: [pr] } = await db.query<any>(
      'SELECT provider_order FROM payment_requests WHERE id = ?', [res.body.id]);
    await settlePaymentRequest(
      { orderId: pr.provider_order, providerRef: 'ch_whole', status: 'completed', providerStatus: 'SUCCEEDED' } as any,
      { via: 'webhook', log: { info() {}, warn() {}, error() {} } } as any);

    expect([await status(first), await status(second)]).toEqual(['active', 'active']);
    const { rows: [money] } = await db.query<any>(
      `SELECT be.status, be.amount, (SELECT SUM(p.amount) FROM payment_requests p
          WHERE p.billing_event_id = be.id AND p.status = 'completed') AS collected
         FROM billing_events be WHERE be.id = (SELECT billing_event_id FROM payment_requests WHERE id = ?)`, [res.body.id]);
    expect({ status: money.status, amount: Number(money.amount), collected: Number(money.collected) })
      .toEqual({ status: 'paid', amount: owed, collected: owed });
  });
});
