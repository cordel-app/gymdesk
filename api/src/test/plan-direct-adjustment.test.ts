// #4338 stage 1 — the Direct Adjustment of an Assigned Membership Plan's lines and Membership Fee:
// stored as a pair on the catalogue and on the plan snapshot, frozen with the plan, written only by
// a Gym Manager (a quantity-only save by Front Desk still works), billed by the engine, and recorded
// on the Billing Event line's reasons by Save & Pay. Integration: the real routers against MySQL.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => Object.assign(Object.create(mod.getPaymentProvider()), {
      createPaymentRequest: async (p: { orderId: string }) => ({ providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' }),
    }),
  };
});
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { withMemberPay } from './memberPay';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request, prepayFutureLines } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const firstOfNextMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};

let gymId: string;
let otherGymId: string;
let planId: number;
let lockerId: number;
let kitId: number;

const as = (method: 'get' | 'post' | 'put', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const setRole = (role: string) => db.query(
  'UPDATE gym_memberships SET role = ? WHERE gym_id = ? AND user_id = ?', [role, gymId, TEST_USER_ID]);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-4338';
  gymId = await createTestGym('Plan Direct Adjustment Gym');
  otherGymId = await createTestGym('Plan Direct Adjustment Other');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: lockerId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, tax_behavior)
     VALUES (?, ?, 'service', 20, 'EUR', 'month', 'active', 0, 'inclusive')`, [gymId, `Locker ${uniq()}`]));
  ({ insertId: kitId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, tax_behavior)
     VALUES (?, ?, 'fee', 100, 'EUR', 'once', 'active', 0, 'inclusive')`, [gymId, `Kit ${uniq()}`]));
  ({ insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 12, 0, 0)`, [gymId, `PDA ${uniq()}`]));
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2025-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
});

afterAll(async () => {
  await setRole('admin');
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the Membership Plan catalogue line carries the pair (the owner\'s answer on #4338)', () => {
  it('stores a Fixed Price, quotes it, keeps it on a save that does not name it', async () => {
    const res = await as('put', `/membership-plans/${planId}/periodical-benefits`)
      .send({ items: [{ product_id: lockerId, quantity: 1, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 15 }] });
    expect(res.status).toBe(200);
    const locker = res.body.find((r: any) => r.product_id === lockerId);
    expect(locker).toMatchObject({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 15, final_price_incl_tax: 15 });
    const kept = await as('put', `/membership-plans/${planId}/periodical-benefits`)
      .send({ items: [{ product_id: lockerId, quantity: 1 }] });
    expect(kept.body.find((r: any) => r.product_id === lockerId).direct_adjustment_action).toBe('fixed_price');
  });

  it('refuses the retired direct_discount_percent and keeps what is stored (#4338 stage 3)', async () => {
    const res = await as('put', `/membership-plans/${planId}/oneoff-benefits`)
      .send({ items: [{ product_id: kitId, quantity: 1, direct_discount_percent: 10 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/direct_discount_percent is no longer accepted/);
  });

  it('refuses an unknown action and a missing amount', async () => {
    for (const item of [
      { product_id: lockerId, quantity: 1, direct_adjustment_action: 'bogus' },
      { product_id: lockerId, quantity: 1, direct_adjustment_action: 'fixed_discount' },
    ]) {
      expect((await as('put', `/membership-plans/${planId}/periodical-benefits`).send({ items: [item] })).status).toBe(400);
    }
  });
});

describe('an Assigned Membership Plan (a Draft)', () => {
  let umId: number;
  let setId: number;

  beforeAll(async () => {
    const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [gymId, 'PDA Member', `pda-${uniq()}@t.com`]);
    const res = await as('post', `/membership-plans/${planId}/assign`)
      .send({ starts_at: firstOfNextMonth(), owner_member_id: memberId, beneficiary_member_ids: [memberId] });
    expect(res.status).toBe(201);
    umId = Number(res.body.id);
    const { rows } = await db.query<any>(
      `SELECT id FROM product_sets WHERE ${productSetOfLegacyAssignmentSql('?', 'product_sets')} ORDER BY id DESC LIMIT 1`, [umId]);
    setId = Number(rows[0].id);
    await prepayFutureLines(gymId, setId); // #4696: the plan starts later.
  });

  it('freezes the catalogue\'s pair onto its plan snapshot lines', async () => {
    const { rows } = await db.query<any>(
      `SELECT l.direct_adjustment_action, l.direct_adjustment_value FROM plan_periodical_snapshots l
         JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = l.plan_snapshot_id
        WHERE j.product_set_id = ? AND l.product_id = ?`, [setId, lockerId]);
    expect(rows[0]).toMatchObject({ direct_adjustment_action: 'fixed_price' });
    expect(Number(rows[0].direct_adjustment_value)).toBe(15);
  });

  it('Front Desk may save a quantity, but not change an adjustment (403)', async () => {
    await setRole('front_desk');
    try {
      const qty = await as('put', `/user-memberships/${umId}/periodical-benefits`)
        .send({ items: [{ product_id: lockerId, quantity: 2 }] });
      expect(qty.status).toBe(200);
      const same = await as('put', `/user-memberships/${umId}/periodical-benefits`)
        .send({ items: [{ product_id: lockerId, quantity: 2, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 15 }] });
      expect(same.status).toBe(200);
      const changed = await as('put', `/user-memberships/${umId}/periodical-benefits`)
        .send({ items: [{ product_id: lockerId, quantity: 2, direct_adjustment_action: 'waive' }] });
      expect(changed.status).toBe(403);
      expect(changed.body.error).toBe('direct_adjustment_admin_only');
      const fee = await as('put', `/user-memberships/${umId}/fee-benefit`).send({ action: 'fixed_price', value: 30 });
      expect(fee.status).toBe(403);
    } finally {
      await setRole('admin');
    }
  });

  it('a Gym Manager changes the line and the fee, and the reads report them', async () => {
    const line = await as('put', `/user-memberships/${umId}/periodical-benefits`)
      .send({ items: [{ product_id: lockerId, quantity: 2, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 3 }] });
    expect(line.status).toBe(200);
    const locker = line.body.find((r: any) => r.product_id === lockerId);
    expect(locker).toMatchObject({ direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 3 });
    // 2 × 20 = 40, then 2 × 3 off = 34.
    expect(locker.final_line_price_incl_tax).toBe(34);
    const fee = await as('put', `/user-memberships/${umId}/fee-benefit`).send({ action: 'fixed_price', value: 30 });
    expect(fee.status).toBe(200);
    expect(fee.body.personal_fee_benefit).toEqual({ action: 'fixed_price', value: 30 });
  });

  it('is tenant-isolated', async () => {
    const res = await as('put', `/user-memberships/${umId}/fee-benefit`, otherGymId).send({ action: 'waive' });
    expect([403, 404]).toContain(res.status);
  });

  it('Save & Pay bills the adjusted amounts and records the adjustments on the Billing Event lines', async () => {
    const review = await as('get', `/product-sets/${setId}/review`);
    expect(review.status).toBe(200);
    const lines = review.body.initial_payment.lines;
    const fee = lines.find((l: any) => l.reasons.some((r: any) => r.code === 'personal_fee_benefit'));
    expect(fee.amount).toBe(30);
    expect(fee.reasons).toEqual([
      { type: 'manual_adjustment', source: 'personal', code: 'personal_fee_benefit', action: 'fixed_price', value: 30, gross_value: 30, name: null },
    ]);
    const lockerLine = lines.find((l: any) => l.reasons.some((r: any) => r.code === 'direct_fixed_discount'));
    expect(lockerLine.amount).toBe(34);

    const pay = await withMemberPay(await as('post', `/product-sets/${setId}/save-and-pay`).send({}));
    expect(pay.status).toBe(201);
    const { rows: events } = await db.query<any>(
      `SELECT id FROM billing_events WHERE product_set_id = ? AND event_type = 'payment_recorded' ORDER BY id DESC LIMIT 1`, [setId]);
    const { rows: stored } = await db.query<any>(
      `SELECT bel.amount, r.reason_code, r.action, r.value FROM billing_event_lines bel
         JOIN billing_event_line_reasons r ON r.billing_event_line_id = bel.id
        WHERE bel.billing_event_id = ? ORDER BY bel.id, r.position`, [Number(events[0].id)]);
    expect(stored.map((r: any) => [r.reason_code, r.action, Number(r.amount)])).toEqual(expect.arrayContaining([
      ['personal_fee_benefit', 'fixed_price', 30],
      ['direct_fixed_discount', 'fixed_discount', 34],
    ]));
  });
});
