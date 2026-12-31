// #4881 stage 2 — a write of a Product Set's plan is about the plan it names, never about the plan that
// happens to be linked first: a set-level request on a set holding several plans is refused, an edit of
// one plan leaves the others as they are whichever was assigned first, and re-deriving a set's snapshots
// never copies the set's dates or Membership Plan onto one of its plans.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const dayFrom = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const TODAY = dayFrom(0);
const staff = (method: 'post' | 'get' | 'put' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(name = 'Writers Member'): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `wpp-${uniq()}@t.com`]);
  return Number(insertId);
}
async function plan(price: number, over: { limit?: string; unit?: 'month' | 'year' } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', ?, NULL, 6, 0, 0)`, [gymId, `WPP-Plan-${uniq()}`, over.limit ?? '1']);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, ?)`,
    [gymId, insertId, over.unit ?? 'month']);
  return Number(insertId);
}
async function assign(owner: number, planId: number, startsAt = TODAY): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: startsAt, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
/** A member's cart holding two plans, `a` assigned first. */
async function twoPlanCart(over: { limit?: string; units?: ['month' | 'year', 'month' | 'year']; secondStart?: string } = {}) {
  const owner = await member();
  const firstPlan = await plan(30, { limit: over.limit, unit: over.units?.[0] });
  const secondPlan = await plan(50, { limit: over.limit, unit: over.units?.[1] });
  const a = await assign(owner, firstPlan);
  const b = await assign(owner, secondPlan, over.secondStart);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, a, b, firstPlan, secondPlan, setId: Number(rows[0].id) };
}
async function promotionFor(planId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable, only_applicable_for_new_members, paid_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 12)`, [gymId, `WPP-Promo-${uniq()}`]);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)', [gymId, insertId, planId]);
  return Number(insertId);
}
/** Everything a plan's writers may change on its snapshot, with who it covers. */
const stored = async (id: number) => ({
  ...(await db.query<any>(
    `SELECT membership_plan_id, member_id, DATE_FORMAT(starts_at, '%Y-%m-%d') AS starts_at, ends_at, paid_periods, membership_fee_price,
            discount_reason, personal_fee_benefit_action, recurring_billing_interval, recurring_billing_unit, schedule_id
       FROM plan_snapshots WHERE id = ?`, [id])).rows[0],
  beneficiaries: (await db.query<any>(
    'SELECT member_id FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ? ORDER BY member_id', [id])).rows.map((r: any) => Number(r.member_id)),
});
const applications = async (id: number) => (await db.query<any>(
  'SELECT id, promotion_id FROM plan_promotion_snapshots WHERE plan_snapshot_id = ? ORDER BY id', [id])).rows;
const cadenceOf = async (id: number) => (await db.query<any>(
  `SELECT s.recurring_billing_unit AS plan, h.cadence_unit AS schedule FROM plan_snapshots s
     JOIN product_set_schedules h ON h.id = s.schedule_id WHERE s.id = ?`, [id])).rows[0];
/** The snapshot an assignment lives on in the owner's Active set. */
const current = async (owner: number, assignment: number) => Number((await db.query<any>(
  `SELECT s.id FROM product_sets ps JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
     JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
    WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active' AND s.anchor_plan_snapshot_id = ?`,
  [gymId, owner, assignment])).rows[0]?.id);

beforeAll(async () => {
  gymId = await createTestGym('Writers per plan gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Writers per plan other gym');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a set-level request on a set holding several plans names its plan (#4881 stage 2)', () => {
  it('every plan write that names none is refused, and no plan changes', async () => {
    const { a, b, firstPlan, setId } = await twoPlanCart({ limit: 'family' });
    const other = await member('Another');
    const promo = await promotionFor(firstPlan);
    const before = [await stored(a), await stored(b)];
    const requests: Array<['get' | 'put' | 'post' | 'delete', string, unknown]> = [
      ['get', '/benefits/periodical', undefined],
      ['put', '/benefits/periodical', { items: [] }],
      ['put', '/billing-duration', { paid_periods: 9 }],
      ['put', '/fee', { membership_fee_price: 1, discount_reason: 'x' }],
      ['put', '/fee-benefit', { action: 'percentage_discount', value: 10 }],
      ['post', '/members', { member_id: other }],
      ['delete', `/members/${other}`, undefined],
      ['post', '/promotions', { promotion_id: promo }],
    ];
    for (const [method, path, body] of requests) {
      const res = await staff(method, `/product-sets/${setId}${path}`).send(body as any);
      expect([path, res.status, res.body.error]).toEqual([path, 409, 'plan_required']);
    }
    expect([await stored(a), await stored(b)]).toEqual(before);
    expect([await applications(a), await applications(b)]).toEqual([[], []]);
  });

  it('a set holding one plan still takes them', async () => {
    const owner = await member();
    const a = await assign(owner, await plan(30));
    const { rows } = await db.query<any>('SELECT product_set_id AS id FROM product_set_plan_snapshots WHERE plan_snapshot_id = ?', [a]);
    expect((await staff('put', `/product-sets/${rows[0].id}/billing-duration`).send({ paid_periods: 9 })).status).toBe(200);
    expect(Number((await stored(a)).paid_periods)).toBe(9);
  });

  for (const which of ['first', 'further'] as const) {
    it(`covers a member on, and applies a Promotion to, the ${which} plan it names, and to no other`, async () => {
      const cart = await twoPlanCart({ limit: 'family' });
      const [target, other, targetPlan] = which === 'first'
        ? [cart.a, cart.b, cart.firstPlan] : [cart.b, cart.a, cart.secondPlan];
      const untouched = await stored(other);
      const covered = await member('Covered');
      const promo = await promotionFor(targetPlan);
      const base = `/product-sets/${cart.setId}`;

      const add = await staff('post', `${base}/members`).send({ member_id: covered, plan_snapshot_id: target });
      expect(add.status, JSON.stringify(add.body)).toBe(200);
      expect((await stored(target)).beneficiaries).toEqual([cart.owner, covered]);
      const apply = await staff('post', `${base}/promotions`).send({ promotion_id: promo, plan_snapshot_id: target });
      expect(apply.status, JSON.stringify(apply.body)).toBe(200);
      expect((await applications(target)).map((r: any) => Number(r.promotion_id))).toEqual([promo]);
      expect(await applications(other)).toEqual([]);

      // An application names its plan by itself, so it is removed from whichever plan holds it.
      const revoke = await staff('delete', `${base}/promotions/${apply.body.application_id}`);
      expect(revoke.status, JSON.stringify(revoke.body)).toBe(200);
      expect(await applications(target)).toEqual([]);
      expect((await staff('delete', `${base}/members/${covered}?plan_snapshot_id=${target}`)).status).toBe(200);
      expect((await stored(target)).beneficiaries).toEqual([cart.owner]);
      expect(await stored(other)).toEqual(untouched);
    });
  }

  it('a plan of another set, or another gym, is a 404', async () => {
    const mine = await twoPlanCart({ limit: 'family' });
    const theirs = await twoPlanCart();
    const someone = await member();
    const foreign = await staff('post', `/product-sets/${mine.setId}/members`).send({ member_id: someone, plan_snapshot_id: theirs.a });
    expect(foreign.status).toBe(404);
    const otherTenant = await staff('post', `/product-sets/${mine.setId}/members`, otherGymId).send({ member_id: someone, plan_snapshot_id: mine.a });
    expect(otherTenant.status).toBe(404);
    expect((await stored(mine.a)).beneficiaries).toEqual([mine.owner]);
  });
});

describe('editing one plan of a running set leaves the others, whichever was assigned first (#4881 stage 2)', () => {
  it('a plan left as the only one keeps its own start date when it is edited after the first was cancelled', async () => {
    const later = dayFrom(10);
    const { owner, a, b } = await twoPlanCart({ secondStart: later });
    expect((await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true })).status).toBe(200);
    const cancel = await staff('delete', `/user-memberships/${a}`);
    expect(cancel.status, JSON.stringify(cancel.body)).toBeLessThan(300);
    expect((await stored(await current(owner, b))).starts_at).toBe(later);

    const edit = await staff('put', `/user-memberships/${b}/fee-benefit`).send({ action: 'percentage_discount', value: 10 });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const after = await stored(await current(owner, b));
    expect([after.personal_fee_benefit_action, after.starts_at]).toEqual(['percentage_discount', later]);
  });

  for (const which of ['first', 'further'] as const) {
    it(`editing the ${which} plan copies it alone and continues its assignment`, async () => {
      const { owner, a, b } = await twoPlanCart();
      expect((await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true })).status).toBe(200);
      const [target, other] = which === 'first' ? [a, b] : [b, a];
      const before = [await current(owner, target), await current(owner, other)];

      const edit = await staff('put', `/user-memberships/${target}/fee-benefit`).send({ action: 'percentage_discount', value: 10 });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);
      const edited = await current(owner, target);
      expect(edited).not.toBe(before[0]);
      expect(await current(owner, other)).toBe(before[1]);
      expect((await stored(edited)).personal_fee_benefit_action).toBe('percentage_discount');
      expect((await stored(before[0])).personal_fee_benefit_action ?? 'no_benefit').toBe('no_benefit');
    });
  }
});

describe('the Billing frequency of a plan in a cart (#4881 stage 2)', () => {
  for (const which of ['first', 'further'] as const) {
    it(`the ${which} plan keeps it while another plan bills on the same schedule`, async () => {
      const { a, b } = await twoPlanCart();
      const res = await staff('put', `/user-memberships/${which === 'first' ? a : b}/billing-duration`)
        .send({ recurring_billing_interval: 1, recurring_billing_unit: 'year' });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect([await cadenceOf(a), await cadenceOf(b)]).toEqual([{ plan: 'month', schedule: 'month' }, { plan: 'month', schedule: 'month' }]);
    });

    it(`the ${which} plan changes it on a schedule of its own, and the other plan keeps billing on its own`, async () => {
      const { a, b } = await twoPlanCart({ units: ['month', 'year'] });
      const [target, other] = which === 'first' ? [a, b] : [b, a];
      const otherBefore = await cadenceOf(other);
      const res = await staff('put', `/user-memberships/${target}/billing-duration`)
        .send({ recurring_billing_interval: 4, recurring_billing_unit: 'week' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await cadenceOf(target)).toEqual({ plan: 'week', schedule: 'week' });
      expect(await cadenceOf(other)).toEqual(otherBefore);
    });
  }
});
