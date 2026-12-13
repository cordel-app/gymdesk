// #4339 stage 1 — a Member Product line's Direct Adjustment through the staff purchase routes:
// what is frozen on the line, what is charged and what the Billing Event line records, who may
// change it, and that the Members App never may. Only the provider's `createPaymentRequest` is
// stubbed.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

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
      });
    },
  };
});

import {
  cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER,
  productProratedToNextFirst as proratedToNextFirst,
} from './helpers';
import { withMemberPay } from './memberPay';

let gymId: string;
let fdGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const as = (gym: () => string) => (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym());
const auth = as(() => gymId);
const fd = as(() => fdGymId);
const base = (memberId: number) => `/members/${memberId}/product-purchases`;

async function member(gym: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, 'Adjust Member', `adj-${uniq()}@test.com`]);
  return insertId;
}

async function product(gym: string, opts: { name: string; amount?: string; frequency?: string; type?: string }): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, ?, ?, 'active', 'public', 0, 'EUR', ?, 'inclusive')`,
    [gym, opts.name, opts.type ?? 'fee', opts.frequency ?? 'once', opts.amount ?? '100.00']);
  return insertId;
}

const draftColumns = async (purchaseId: number) => (await db.query<any>(
  `SELECT unit_price, list_price, direct_adjustment_action, direct_adjustment_value, IF(direct_adjustment_action = 'percentage_discount', direct_adjustment_value, NULL) AS direct_discount_percent, direct_discount_amount
     FROM product_oneoff_snapshots WHERE source_id = ?`, [purchaseId])).rows[0];

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-4339';
  gymId = await createTestGym('Direct Adjustment Gym');
  await createTestMembership(gymId, 'admin');
  fdGymId = await createTestGym('Direct Adjustment Front Desk Gym');
  await createTestMembership(fdGymId, 'front_desk');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  for (const g of [gymId, fdGymId]) {
    await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM billing_events WHERE gym_id = ?', [g]);
  }
  await cleanupTestGyms();
  await db.end();
});

describe('a one-time Product (#4339)', () => {
  it('quotes and freezes each adjustment, and reports it on the Products read', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Kit ${uniq()}`, amount: '50.00' });

    const quote = await auth(request.post(`${base(m)}/quote`))
      .send({ product_id: p, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 12.5 });
    expect(quote.status).toBe(200);
    expect(quote.body).toMatchObject({ final_price: 37.5, direct_discount_amount: 12.5, direct_adjustment_action: 'fixed_discount' });

    const saved = await auth(request.post(base(m)))
      .send({ product_id: p, draft: true, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 30 });
    expect(saved.status).toBe(201);
    expect(saved.body.amount).toBe(30);
    expect(await draftColumns(saved.body.purchaseId)).toMatchObject({
      unit_price: '30.00', list_price: '50.00', direct_adjustment_action: 'fixed_price', direct_adjustment_value: '30.00',
      direct_discount_percent: null, direct_discount_amount: '20.00',
    });

    const list = await auth(request.get(`/members/${m}/products`));
    const row = list.body.items.find((i: any) => i.id === saved.body.purchaseId);
    expect(row).toMatchObject({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 30 });
  });

  it('lets a Fixed Price above the running price change nothing', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Kit ${uniq()}`, amount: '50.00' });
    const quote = await auth(request.post(`${base(m)}/quote`))
      .send({ product_id: p, direct_adjustment_action: 'fixed_price', direct_adjustment_value: 80 });
    expect(quote.body).toMatchObject({ final_price: 50, direct_discount_amount: null });
  });

  it('completes a waived purchase at once, with its reason on the Billing Event line', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Kit ${uniq()}`, amount: '50.00' });
    const bought = await auth(request.post(base(m))).send({ product_id: p, direct_adjustment_action: 'waive' });
    expect(bought.status).toBe(201);
    expect(bought.body).toMatchObject({ amount: 0, completed: true, checkoutUrl: null });
  });

  it('records the adjustment as the line reason when the purchase is paid', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Kit ${uniq()}`, amount: '50.00' });
    const saved = await auth(request.post(base(m)))
      .send({ product_id: p, draft: true, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 10 });
    expect(saved.status).toBe(201);
    const checkout = await auth(request.post(`${base(m)}/checkout`)).send({ method: 'cash' });
    expect(checkout.status).toBeLessThan(300);
    const { rows } = await db.query<any>(
      `SELECT bel.amount, r.reason_type, r.reason_code, r.action, r.value
         FROM billing_event_lines bel
         JOIN billing_events be ON be.id = bel.billing_event_id
         JOIN billing_event_line_reasons r ON r.billing_event_line_id = bel.id
        WHERE be.gym_id = ? AND be.member_id = ?`, [gymId, m]);
    expect(rows.map((r: any) => [Number(r.amount), r.reason_type, r.reason_code, r.action, Number(r.value)]))
      .toEqual([[40, 'manual_adjustment', 'direct_fixed_discount', 'fixed_discount', 10]]);
  });

  it('refuses an invalid adjustment rather than coercing it', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Kit ${uniq()}` });
    const bad = await auth(request.post(`${base(m)}/quote`)).send({ product_id: p, direct_adjustment_action: 'bogus' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_direct_adjustment');
    const zero = await auth(request.post(`${base(m)}/quote`))
      .send({ product_id: p, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 100 });
    expect(zero.status).toBe(400);
    expect(zero.body.error).toBe('final_price_not_positive');
  });
});

describe('a recurring Product line (#4339)', () => {
  it('keeps the list price on the line and charges the adjustment per period, recording it', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Locker ${uniq()}`, amount: '20.00', frequency: 'month', type: 'service' });
    const buy = await auth(request.post(base(m)))
      .send({ product_id: p, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 5 });
    expect(buy.status).toBe(201);
    const { rows } = await db.query<any>(
      `SELECT s.unit_price, s.list_price, s.direct_adjustment_action, s.direct_adjustment_value, IF(s.direct_adjustment_action = 'percentage_discount', s.direct_adjustment_value, NULL) AS direct_discount_percent
         FROM product_set_periodical_snapshots lnk JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        WHERE lnk.product_set_id = ?`, [buy.body.product_set_id]);
    expect(rows).toEqual([expect.objectContaining({
      unit_price: '20.00', list_price: '20.00', direct_adjustment_action: 'fixed_discount', direct_adjustment_value: '5.00',
      direct_discount_percent: null,
    })]);

    const products = await auth(request.get(`/members/${m}/products`));
    const line = products.body.items.find((i: any) => i.product_id === p);
    expect(line).toMatchObject({ direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 5 });

    const sp = await withMemberPay(await auth(request.post(`/product-sets/${buy.body.product_set_id}/save-and-pay`)).send({}));
    expect(sp.status).toBe(201);
    expect(sp.body.amount).toBe(proratedToNextFirst(15));
    const { rows: reasons } = await db.query<any>(
      `SELECT r.reason_code FROM billing_events be
         JOIN billing_event_lines bel ON bel.billing_event_id = be.id
         JOIN billing_event_line_reasons r ON r.billing_event_line_id = bel.id
        WHERE be.gym_id = ? AND be.product_set_id = ?`, [gymId, buy.body.product_set_id]);
    expect(reasons.map((r: any) => r.reason_code)).toContain('direct_fixed_discount');
  });

  it('edits the adjustment on the Draft line and clears it on an explicit none', async () => {
    const m = await member(gymId);
    const p = await product(gymId, { name: `Locker ${uniq()}`, amount: '20.00', frequency: 'month', type: 'service' });
    const buy = await auth(request.post(base(m))).send({ product_id: p, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 25 });
    const lineId = Number((await db.query<any>(
      `SELECT s.source_id FROM product_set_periodical_snapshots lnk JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        WHERE lnk.product_set_id = ?`, [buy.body.product_set_id])).rows[0].source_id);
    const stored = async () => (await db.query<any>(
      `SELECT s.unit_price, s.direct_adjustment_action, IF(s.direct_adjustment_action = 'percentage_discount', s.direct_adjustment_value, NULL) AS direct_discount_percent FROM product_set_periodical_snapshots lnk
         JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id WHERE lnk.product_set_id = ?`,
      [buy.body.product_set_id])).rows[0];
    // A percentage is frozen on the unit price (#1521) and stored as the pair.
    expect(await stored()).toMatchObject({ unit_price: '15.00', direct_adjustment_action: 'percentage_discount', direct_discount_percent: '25.00' });

    const edit = await auth(request.put(`${base(m)}/recurring/${lineId}`))
      .send({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 12 });
    expect(edit.status).toBe(200);
    expect(await stored()).toMatchObject({ unit_price: '20.00', direct_adjustment_action: 'fixed_price', direct_discount_percent: null });

    await auth(request.put(`${base(m)}/recurring/${lineId}`)).send({ direct_adjustment_action: 'no_adjustment' });
    expect(await stored()).toMatchObject({ unit_price: '20.00', direct_adjustment_action: null });
  });
});

describe('only a Gym Manager changes an adjustment (#4339)', () => {
  it('refuses a change from another role, and keeps the stored one on a quantity-only save', async () => {
    const m = await member(fdGymId);
    const p = await product(fdGymId, { name: `Kit ${uniq()}`, amount: '50.00' });
    const refused = await fd(request.post(base(m))).send({ product_id: p, draft: true, direct_adjustment_action: 'waive' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('direct_discount_not_allowed');

    // An adjustment an Admin set (written here as the admin route would) survives a quantity edit.
    const saved = await fd(request.post(base(m))).send({ product_id: p, draft: true });
    expect(saved.status).toBe(201);
    await db.query(
      `UPDATE product_oneoff_snapshots SET direct_adjustment_action = 'fixed_price', direct_adjustment_value = 30, unit_price = 30
        WHERE source_id = ?`, [saved.body.purchaseId]);
    const qty = await fd(request.put(`${base(m)}/${saved.body.purchaseId}`)).send({ quantity: 2 });
    expect(qty.status).toBe(200);
    expect(qty.body.amount).toBe(60);
    const changed = await fd(request.put(`${base(m)}/${qty.body.purchaseId}`))
      .send({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 20 });
    expect(changed.status).toBe(403);
  });

});
