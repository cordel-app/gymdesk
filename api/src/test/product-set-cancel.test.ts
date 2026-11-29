// #2747 stage 1 — cancelling a Pending Payment Product Set from the Admin
// (`POST /product-sets/:id/cancel`) and the Members App (`POST /me/product-sets/:id/cancel`).
// Integration: the set is kept as `cancelled`, its events are cancelled, its open
// attempts closed with the provider's status untouched, its assignment and one-time
// purchases cancelled, and a late payment never reactivates it.
import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';

// The provider read-back is stubbed per order; everything else is the real provider.
const lookups = new Map<string, string>();
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => ({
          providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
        }),
        getPaymentStatus: async (ref: string) => {
          const { rows } = await (await import('../infra/db')).db.query<any>(
            'SELECT provider_order FROM payment_requests WHERE provider_ref = ?', [ref]);
          const providerStatus = lookups.get(ref);
          if (!providerStatus) throw new Error('provider unreachable');
          return { orderId: rows[0].provider_order, providerRef: ref, providerStatus,
            status: providerStatus === 'SUCCEEDED' ? 'completed' : 'failed' };
        },
      });
    },
  };
});

import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, linkTestSetToAssignment, request, TEST_AUTH_HEADER } from './helpers';
import { testAssignmentWrite } from './assignmentFixture';
import { withMemberPay } from './memberPay';

const SECRET = 'test-product-set-cancel';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const asMember = (clerk: string, path: string) => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any).mockResolvedValueOnce({ sub: clerk } as any);
  return request.post(`/me/product-sets${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
};

function signed(payload: unknown) {
  const raw = JSON.stringify(payload);
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
}

async function member(clerk: string | null = null): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Cancel Member', `cancel-${uniq()}@test.com`, clerk]);
  return insertId;
}
async function plan(price: number, cadence: [number, string] = [1, 'month']): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `Cancel-Plan-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, ?, ?)`,
    [gymId, insertId, cadence[0], cadence[1]]);
  return insertId;
}

async function pending(memberId?: number, opts: { assignment?: boolean; cadence?: [number, string] } = {}) {
  const ownerId = memberId ?? await member();
  const c = await auth(request.post('/product-sets')).send({ member_id: ownerId, membership_plan_id: await plan(40, opts.cadence), starts_at: TODAY });
  expect(c.status).toBe(201);
  const pay = await withMemberPay(await auth(request.post(`/product-sets/${c.body.id}/save-and-pay`)).send({}));
  expect(pay.body.status).toBe('pending_payment');
  // A plan chosen in the Members App has no assignment until it is paid (#2743);
  // an Admin Save & Pay is linked to one.
  let umId: number | null = null;
  if (opts.assignment !== false) {
    ({ insertId: umId } = await testAssignmentWrite(
      `INSERT INTO user_memberships (gym_id, member_id, status, starts_at) VALUES (?, ?, 'pending_payment', ?)`,
      [gymId, ownerId, TODAY]));
    await linkTestSetToAssignment(Number(c.body.id), Number(umId));
  }
  const { rows } = await db.query<any>(
    `SELECT pr.id, pr.provider_ref, pr.provider_order FROM payment_requests pr
       JOIN billing_events be ON be.id = pr.billing_event_id WHERE be.product_set_id = ?`, [c.body.id]);
  return { id: Number(c.body.id), memberId: ownerId, umId, request: rows[0] };
}

const one = async (sql: string, params: unknown[]) => (await db.query<any>(sql, params)).rows[0];

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('PS cancel gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('Cancel a Pending Payment Product Set (#2747)', () => {
  it('keeps the set as cancelled, cancels its event and closes its attempt with the provider status untouched', async () => {
    const p = await pending();
    lookups.set(p.request.provider_ref, 'PENDING');
    const amountBefore = (await one('SELECT amount FROM billing_events WHERE product_set_id = ?', [p.id])).amount;
    const res = await auth(request.post(`/product-sets/${p.id}/cancel`));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');

    const set = await one('SELECT status, cancelled_at, cancelled_by FROM product_sets WHERE id = ?', [p.id]);
    expect(set.status).toBe('cancelled');
    expect(set.cancelled_at).not.toBeNull();
    const ev = await one('SELECT amount, cancelled_at FROM billing_events WHERE product_set_id = ?', [p.id]);
    expect(ev.cancelled_at).not.toBeNull();
    expect(ev.amount).toBe(amountBefore);
    const pr = await one('SELECT status, provider_status FROM payment_requests WHERE id = ?', [p.request.id]);
    expect(pr.status).toBe('expired');
    expect(pr.provider_status).toBe('PENDING');
    const um = await one(`SELECT status, closed_at FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [p.umId]);
    expect(um.status).toBe('cancelled');
    expect(um.closed_at).not.toBeNull();
    // The snapshots are kept, and the owner's in-flight slot is free again.
    const snaps = await one('SELECT COUNT(*) AS n FROM product_set_plan_snapshots WHERE product_set_id = ?', [p.id]);
    expect(Number(snaps.n)).toBeGreaterThan(0);
    const next = await auth(request.post('/product-sets')).send({ member_id: p.memberId, membership_plan_id: await plan(10), starts_at: TODAY });
    expect(next.status).toBe(201);
  });

  it('is idempotent: a second cancel answers 200 and changes nothing', async () => {
    const p = await pending();
    lookups.set(p.request.provider_ref, 'PENDING');
    expect((await auth(request.post(`/product-sets/${p.id}/cancel`))).status).toBe(200);
    const before = await one('SELECT cancelled_at FROM product_sets WHERE id = ?', [p.id]);
    const again = await auth(request.post(`/product-sets/${p.id}/cancel`));
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('cancelled');
    const after = await one('SELECT cancelled_at FROM product_sets WHERE id = ?', [p.id]);
    expect(String(after.cancelled_at)).toBe(String(before.cancelled_at));
  });

  it('a payment the provider reports captured is settled first, so the set is active and not cancelled', async () => {
    const p = await pending();
    lookups.set(p.request.provider_ref, 'SUCCEEDED');
    const res = await auth(request.post(`/product-sets/${p.id}/cancel`));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_pending_payment');
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [p.id])).status).toBe('active');
  });

  it('an authorized payment, or one the provider cannot be asked about, is not cancelled', async () => {
    const authorized = await pending();
    lookups.set(authorized.request.provider_ref, 'AUTHORIZED');
    const a = await auth(request.post(`/product-sets/${authorized.id}/cancel`));
    expect(a.status).toBe(409);
    expect(a.body.error).toBe('payment_unresolved');
    expect((await one('SELECT provider_status FROM payment_requests WHERE id = ?', [authorized.request.id])).provider_status).toBe('AUTHORIZED');

    const unreachable = await pending();
    lookups.delete(unreachable.request.provider_ref);
    const u = await auth(request.post(`/product-sets/${unreachable.id}/cancel`));
    expect(u.status).toBe(409);
    expect(u.body.error).toBe('payment_unresolved');
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [unreachable.id])).status).toBe('pending_payment');
  });

  it('a late payment webhook records the money but never reactivates a cancelled set', async () => {
    const p = await pending();
    lookups.set(p.request.provider_ref, 'PENDING');
    expect((await auth(request.post(`/product-sets/${p.id}/cancel`))).status).toBe(200);
    const chargeId = `ch_${uniq()}`;
    const hook = await signed({
      id: `evt_${chargeId}`, type: 'charge.succeeded', objectId: chargeId, objectType: 'charge',
      object: { id: chargeId, orderId: p.request.provider_order, status: 'SUCCEEDED' },
    });
    expect(hook.status).toBe(200);
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [p.id])).status).toBe('cancelled');
    expect((await one(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [p.umId])).status).toBe('cancelled');
    const pr = await one('SELECT status FROM payment_requests WHERE id = ?', [p.request.id]);
    expect(pr.status).toBe('completed');
  });

  it('only a pending_payment set can be cancelled', async () => {
    const memberId = await member();
    const c = await auth(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: await plan(40), starts_at: TODAY });
    const res = await auth(request.post(`/product-sets/${c.body.id}/cancel`));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_pending_payment');
  });

  it('is tenant-scoped', async () => {
    const p = await pending();
    const other = await createTestGym('PS cancel other gym');
    await createTestMembership(other, 'admin');
    const res = await request.post(`/product-sets/${p.id}/cancel`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', other);
    expect(res.status).toBe(404);
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [p.id])).status).toBe('pending_payment');
  });

  it('a member cancels their own pending set, and not another member\'s', async () => {
    const clerk = `ps-cancel-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const own = await pending(await member(clerk));
    lookups.set(own.request.provider_ref, 'PENDING');
    const foreign = await pending();

    const denied = await asMember(clerk, `/${foreign.id}/cancel`);
    expect(denied.status).toBe(404);
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [foreign.id])).status).toBe('pending_payment');

    const res = await asMember(clerk, `/${own.id}/cancel`);
    expect(res.status).toBe(200);
    // #3309: the member's cancel ends the payment attempt and returns the purchase to the cart.
    expect(res.body.status).toBe('in_cart');
  });

  it('#2746 stage 3: the owner\'s read of a pending set reports the initial event amount the cart pays', async () => {
    const clerk = `ps-pending-read-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const own = await pending(await member(clerk));
    const event = await one(
      `SELECT amount FROM billing_events WHERE product_set_id = ? AND event_type = 'payment_recorded' ORDER BY id DESC LIMIT 1`, [own.id]);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any).mockResolvedValueOnce({ sub: clerk } as any);
    const res = await request.get(`/me/product-sets/${own.id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('pending_payment');
    expect(res.body.pending_amount).toBe(Number(event.amount));
    expect(res.body.pending_amount).toBeGreaterThan(0);
    expect(res.body.cart).toEqual({ plans: 1, products: 0, changes: 0 });
  });

  it('#3286: the member\'s pending plan and its payment request name the Pending Payment Product Set they belong to', async () => {
    for (const assignment of [true, false]) {
      const clerk = `ps-pending-link-${assignment}-${uniq()}`;
      await createTestMembership(gymId, 'member', clerk);
      const own = await pending(await member(clerk), { assignment });

      vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
      const me = await request.get('/me/membership').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
      expect(me.status).toBe(200);
      // With the legacy assignment projection the pending plan is the assignment; without it, the set.
      expect(me.body.pending_membership).toMatchObject({ product_set_id: own.id });
      if (assignment) expect(me.body.pending_membership.id).toBe(own.umId);

      vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
      const reqs = await request.get('/me/payment-requests').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
      expect(reqs.status).toBe(200);
      expect(reqs.body.find((r: any) => r.id === own.request.id)).toMatchObject({ product_set_id: own.id });
    }
  });

  it('#2747 stage 2: a cancelled plan that never had an assignment is listed under Past in both apps', async () => {
    const clerk = `ps-cancel-past-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const memberId = await member(clerk);
    const unassigned = await pending(memberId, { assignment: false });
    lookups.set(unassigned.request.provider_ref, 'PENDING');
    // Staff cancel keeps the set as `cancelled` (#2747); a member's own cancel returns it to the cart (#3309).
    expect((await auth(request.post(`/product-sets/${unassigned.id}/cancel`)).send({})).status).toBe(200);

    // The Admin's Member card: listed beside the plans, dated by the cancel.
    const config = await auth(request.get(`/user-memberships/member/${memberId}/configuration`));
    expect(config.status).toBe(200);
    expect(config.body.cancelled_product_sets).toEqual([
      expect.objectContaining({ id: unassigned.id, status: 'cancelled', cancelled_at: TODAY, user_membership_id: null }),
    ]);
    expect(config.body.product_sets.map((r: any) => r.id)).not.toContain(unassigned.id);

    // The member's own My Products: a past plan, status cancelled, ended the day it was cancelled.
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const me = await request.get('/me/membership').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(me.status).toBe(200);
    expect(me.body.pending_membership).toBeNull();
    expect(me.body.past_memberships).toEqual([
      expect.objectContaining({ product_set_id: unassigned.id, status: 'cancelled', lifecycle_status: 'cancelled', ended_on: TODAY }),
    ]);
  });

  it('a member who cancels a checkout can Save & Pay a plan on the same schedule the same day', async () => {
    const memberId = await member();
    const first = await pending(memberId, { assignment: false });
    lookups.set(first.request.provider_ref, 'PENDING');
    expect((await auth(request.post(`/product-sets/${first.id}/cancel`)).send({})).status).toBe(200);
    const firstEvent = await one('SELECT schedule_id, cancelled_at FROM billing_events WHERE product_set_id = ?', [first.id]);
    expect(firstEvent.schedule_id).not.toBeNull();

    // Same monthly cadence, same day: the cancelled, unpaid initial event held that period.
    const second = await pending(memberId, { assignment: false });
    const secondEvent = await one('SELECT schedule_id, period_start FROM billing_events WHERE product_set_id = ?', [second.id]);
    expect(secondEvent.schedule_id).toBe(firstEvent.schedule_id);

    // The cancelled event stays as history, released from the schedule.
    const released = await one('SELECT schedule_id, cancelled_at FROM billing_events WHERE product_set_id = ?', [first.id]);
    expect(released.schedule_id).toBeNull();
    expect(released.cancelled_at).not.toBeNull();
  });

  it('#2887: a cancelled cart that only carried the previous set\'s plan is no past plan of its own', async () => {
    const clerk = `ps-cancel-carried-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    const memberId = await member(clerk);
    // The plan the member chose and cancelled: a past plan.
    const chosen = await pending(memberId, { assignment: false });
    lookups.set(chosen.request.provider_ref, 'PENDING');
    // Staff cancellation keeps a set as `cancelled` (#2747); a member's own returns it to the cart (#3309).
    expect((await auth(request.post(`/product-sets/${chosen.id}/cancel`)).send({})).status).toBe(200);
    // A later cart whose plan is the previous set's own snapshot, linked rather than
    // added (#2125 M4b-3): cancelling it cancels no plan.
    // A 4-weekly plan bills on a schedule of its own, so this Save & Pay does not
    // collide with the cancelled set's initial event on the monthly schedule.
    const cart = await pending(memberId, { assignment: false, cadence: [4, 'week'] });
    await db.query('UPDATE product_sets SET previous_product_set_id = ? WHERE id = ?', [chosen.id, cart.id]);
    await db.query('DELETE FROM product_set_plan_snapshots WHERE product_set_id = ?', [cart.id]);
    await db.query(
      `INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id)
       SELECT ?, plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?`, [cart.id, chosen.id]);
    lookups.set(cart.request.provider_ref, 'PENDING');
    expect((await auth(request.post(`/product-sets/${cart.id}/cancel`)).send({})).status).toBe(200);

    const config = await auth(request.get(`/user-memberships/member/${memberId}/configuration`));
    expect(config.status).toBe(200);
    expect(config.body.cancelled_product_sets.map((r: any) => r.id)).toEqual([chosen.id]);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const me = await request.get('/me/membership').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(me.status).toBe(200);
    expect(me.body.past_memberships.map((r: any) => r.product_set_id)).toEqual([chosen.id]);
  });

  it('#2747 stage 2: a cancelled set linked to an assignment is listed through that assignment, not twice', async () => {
    const p = await pending();
    lookups.set(p.request.provider_ref, 'PENDING');
    expect((await auth(request.post(`/product-sets/${p.id}/cancel`)).send({})).status).toBe(200);

    const config = await auth(request.get(`/user-memberships/member/${p.memberId}/configuration`));
    expect(config.body.cancelled_product_sets).toEqual([]);
    const row = config.body.plans.find((r: any) => r.id === p.umId);
    expect(row).toEqual(expect.objectContaining({ status: 'cancelled' }));
    expect(Number(row.is_live)).toBe(0);
  });
});
