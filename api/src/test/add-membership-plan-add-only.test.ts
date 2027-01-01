// #4704 — the Member profile's `+ Add Membership Plan` only ever adds: the Draft it opens
// (`on_conflict: 'add'`) carries the running plans, so whichever way the cart is paid the running plan
// stays Active, keeps its future charges, and the new one becomes Active beside it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym,
  createTestMembership, request,
} from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Add Only Member', `add-only-${uniq()}@t.com`]);
  return insertId;
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `AO-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return insertId;
}
const assign = (owner: number, planId: number, extra: Record<string, unknown> = {}) =>
  staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [], ...extra,
  });
/** What the Member profile sends. */
const add = (owner: number, planId: number, extra: Record<string, unknown> = {}) =>
  assign(owner, planId, { on_conflict: 'add', ...extra });
const setOf = async (owner: number) => Number((await db.query<any>(
  `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status IN ('in_cart','pending_payment')`, [gymId, owner])).rows[0]?.id);
const statuses = async (owner: number) => {
  const cfg = await staff('get', `/user-memberships/member/${owner}/configuration`);
  expect(cfg.status).toBe(200);
  return new Map((cfg.body.plans as any[]).map((r) => [Number(r.id), r.status]));
};
const futureEvents = async (owner: number) => (await db.query<any>(
  `SELECT DISTINCT be.amount FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
    WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active' AND be.cancelled_at IS NULL AND be.billing_date > ?`,
  [gymId, owner, TODAY])).rows.map((r: any) => Number(r.amount));

beforeAll(async () => {
  gymId = await createTestGym('Add only gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

/** A member whose plan has been running for a while, or since `startsAt`. */
async function running(price = 30, startsAt = '2026-10-10') {
  const owner = await member();
  const p = await plan(price);
  const a = await createTestDraftAssignment(gymId, owner, p, { startsAt, config: { membership_fee_price: price } });
  await activateTestAssignment(gymId, a);
  return { owner, a: Number(a) };
}

async function added(price = 50, extra: Record<string, unknown> = {}, runningSince?: string) {
  const { owner, a } = await running(30, runningSince);
  const b = await add(owner, await plan(price), extra);
  expect(b.status, JSON.stringify(b.body)).toBe(201);
  return { owner, a, b: Number(b.body.id), setId: await setOf(owner) };
}
const replacementOf = async (id: number) => (await db.query<any>(
  'SELECT replace_on_activation AS on_activation, replaces_assignment_id AS replaces FROM plan_snapshots WHERE id = ?', [id])).rows[0];
async function expectBothActive(owner: number, a: number, b: number) {
  const now = await statuses(owner);
  expect([now.get(a), now.get(b)]).toEqual(['active', 'active']);
}

describe('+ Add Membership Plan with a plan already Active (#4704)', () => {
  it('shows the running plan as staying, and records an Add', async () => {
    const { owner, a, b, setId } = await added();
    const review = await staff('get', `/product-sets/${setId}/review`);
    expect(review.status).toBe(200);
    const states = review.body.summary_items.filter((i: any) => i.type === 'plan').map((i: any) => i.state);
    expect(states).toHaveLength(2);
    expect(states).not.toContain('cancelling');
    expect(await replacementOf(b)).toEqual({ on_activation: 0, replaces: null });
    const now = await statuses(owner);
    expect([now.get(a), now.get(b)]).toEqual(['active', 'in_cart']);
  });

  it('paid at the desk: both plans Active, both billed from then on, only the new one charged today', async () => {
    const { owner, a, b, setId } = await added();
    const { rows: before } = await db.query<any>('SELECT ends_at, closed_at FROM plan_snapshots WHERE id = ?', [a]);
    const pay = await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' });
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect(pay.body.amount).toBeGreaterThan(0);
    expect(pay.body.amount).toBeLessThanOrEqual(50);
    await expectBothActive(owner, a, b);
    expect((await db.query<any>('SELECT ends_at, closed_at FROM plan_snapshots WHERE id = ?', [a])).rows).toEqual(before);
    // One event per period: both fees on it, or one each.
    const amounts = await futureEvents(owner);
    expect(amounts.includes(80) || (amounts.includes(30) && amounts.includes(50)), String(amounts)).toBe(true);
    expect((await replacementOf(b)).on_activation).toBe(0);
  });

  it.each([['for a while', undefined], ['since today', TODAY]])('a plan running %s: through Pending Payment and the assignment\'s own payment: no question asked, no choice sent, both Active', async (_, since) => {
    const { owner, a, b, setId } = await added(50, {}, since);
    const { body: review } = await staff('get', `/product-sets/${setId}/review`);
    const save = await staff('post', `/user-memberships/${b}/save-and-pay`).send({});
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const pending = await statuses(owner);
    expect([pending.get(a), pending.get(b)]).toEqual(['active', 'pending_payment']);
    expect(await replacementOf(b)).toEqual({ on_activation: 0, replaces: null });
    // The event it wrote asks for what the review showed, today.
    const { rows: events } = await db.query<any>(
      `SELECT amount, DATE_FORMAT(billing_date, '%Y-%m-%d') AS on_date FROM billing_events
        WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded'`, [gymId, setId]);
    expect(events).toEqual([{ amount: Number(review.amount_due).toFixed(2), on_date: TODAY }]);
    const paid = await staff('post', `/user-memberships/${b}/record-payment`).send({});
    expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300);
    await expectBothActive(owner, a, b);
  });

  it('a free plan is activated beside the running one, on either route', async () => {
    const one = await added(0);
    expect((await staff('post', `/product-sets/${one.setId}/activate`).send({})).status).toBe(200);
    await expectBothActive(one.owner, one.a, one.b);
    const two = await added(0);
    expect((await staff('post', `/user-memberships/${two.b}/activate`).send({})).status).toBeLessThan(300);
    await expectBothActive(two.owner, two.a, two.b);
  });

  it('a plan that starts later leaves the running one Active', async () => {
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    const { owner, a, b, setId } = await added(50, { starts_at: later });
    expect((await staff('post', `/product-sets/${setId}/activate`).send({})).status).toBe(200);
    await expectBothActive(owner, a, b);
  });

  it('a third plan joins the cart, and all three end up Active', async () => {
    const { owner, a, b, setId } = await added();
    const c = await add(owner, await plan(20));
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await staff('post', `/product-sets/${setId}/pay`).send({ method: 'cash' })).status).toBe(201);
    await expectBothActive(owner, a, b);
    expect((await statuses(owner)).get(Number(c.body.id))).toBe('active');
  });

  it('joining a cart opened without the choice brings the running plan into it', async () => {
    const { owner, a } = await running();
    const b = await assign(owner, await plan(50));
    const c = await add(owner, await plan(20));
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await staff('post', `/product-sets/${await setOf(owner)}/pay`).send({ method: 'cash' })).status).toBe(201);
    await expectBothActive(owner, a, Number(c.body.id));
    expect((await statuses(owner)).get(Number(b.body.id))).toBe('active');
  });

  it('joining a cart that explicitly replaces a plan does not undo that Replace', async () => {
    const { owner, a } = await running();
    const b = await staff('post', `/user-memberships/${a}/assign-new-plan`).send({ membership_plan_id: await plan(50), starts_at: TODAY });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const c = await add(owner, await plan(20));
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await staff('post', `/product-sets/${await setOf(owner)}/pay`).send({ method: 'cash' })).status).toBe(201);
    const now = await statuses(owner);
    expect([now.get(a), now.get(Number(b.body.id)), now.get(Number(c.body.id))]).toEqual(['superseded', 'active', 'active']);
  });

  it('deleting the added plan leaves no cart behind and the running plan untouched', async () => {
    const { owner, a, b } = await added();
    expect((await staff('delete', `/user-memberships/${b}/draft`)).status).toBe(204);
    expect(await setOf(owner)).toBeNaN();
    expect([...(await statuses(owner))]).toEqual([[a, 'active']]);
  });

  it('with nothing running it opens a cart holding the new plan alone', async () => {
    const owner = await member();
    const b = await add(owner, await plan(50));
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect([...(await statuses(owner))]).toEqual([[Number(b.body.id), 'in_cart']]);
  });
});

describe('an explicit Replace is unchanged (#4704)', () => {
  it('still asks, and supersedes the running plan only on the confirmed resend', async () => {
    const { owner, a } = await running();
    const b = await staff('post', `/user-memberships/${a}/assign-new-plan`).send({ membership_plan_id: await plan(50), starts_at: TODAY });
    const ask = await staff('post', `/user-memberships/${b.body.id}/save-and-pay`).send({});
    expect(ask.status).toBe(409);
    expect(ask.body.error).toBe('active_plan_exists');
    expect((await staff('post', `/user-memberships/${b.body.id}/save-and-pay`).send({ confirm: true })).status).toBe(200);
    expect((await replacementOf(b.body.id)).on_activation).toBe(1);
    expect((await staff('post', `/user-memberships/${b.body.id}/record-payment`).send({})).status).toBeLessThan(300);
    const now = await statuses(owner);
    expect([now.get(a), now.get(Number(b.body.id))]).toEqual(['superseded', 'active']);
  });

  it('on the day the running plan renews, charges the new plan and leaves that renewal as it is', async () => {
    const { owner, a } = await running();
    // The running plan's next obligation falls due today (on the 1st it already does).
    const obligations = async () => (await db.query<any>(
      `SELECT be.id, be.amount, be.cancelled_at, be.schedule_id, DATE_FORMAT(be.period_start, '%Y-%m-%d') AS period_start
         FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
        WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND be.event_type = 'charge_created' ORDER BY be.billing_date, be.id`,
      [gymId, owner])).rows;
    const [next] = await obligations();
    await db.query('UPDATE billing_events SET period_start = ?, billing_date = ? WHERE id = ?', [TODAY, TODAY, next.id]);
    await db.query('UPDATE billing_event_lines SET period_start = ? WHERE billing_event_id = ?', [TODAY, next.id]);
    const renewal = (await obligations())[0];
    expect(renewal).toMatchObject({ id: next.id, period_start: TODAY, cancelled_at: null });

    const b = await staff('post', `/user-memberships/${a}/assign-new-plan`).send({ membership_plan_id: await plan(50), starts_at: TODAY });
    const sent = await staff('post', `/user-memberships/${b.body.id}/save-and-pay`).send({ confirm: true });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const paid = await staff('post', `/user-memberships/${b.body.id}/record-payment`).send({});
    expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300);

    const now = await statuses(owner);
    expect([now.get(a), now.get(Number(b.body.id))]).toEqual(['superseded', 'active']);
    // One renewal today, the running plan's own, unchanged: the new plan's first period is its payment.
    expect((await obligations()).filter((e: any) => e.period_start === TODAY)).toEqual([renewal]);
    const { rows: initial } = await db.query<any>(
      `SELECT DATE_FORMAT(be.billing_date, '%Y-%m-%d') AS date, be.status FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
        WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND be.event_type = 'payment_recorded'`, [gymId, owner]);
    expect(initial).toEqual([{ date: TODAY, status: 'paid' }]);
  });
});
