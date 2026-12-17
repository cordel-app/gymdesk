// #4563 — a manual adjustment reason carries the figure staff typed, so every view can print it:
// a Fixed Discount on a Product stored VAT-exclusive is priced on the net basis (`value`), and the
// reason also stores the VAT-inclusive amount staff entered (`gross_value`). Integration: the stored
// reason row, the Admin's Billing Event read and the Members App's past payments read agree.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Only the call that would reach Monei is stubbed.
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      let real: object = {};
      try { real = mod.getPaymentProvider(); } catch { /* only createPaymentRequest is needed */ }
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => ({
          providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
        }),
      });
    },
  };
});

import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let taxRateId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const h = (gym = () => gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym() });
const asMember = (sub: string) => vi.mocked(verifyToken).mockResolvedValueOnce({ sub } as any);

async function member(): Promise<{ clerk: string; id: number }> {
  const clerk = `maf-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Adjusted Member', `${clerk}@t.com`, clerk]);
  return { clerk, id: insertId };
}

/** A monthly Product stored VAT-exclusive at 21%: €50.00 net, €60.50 with VAT. */
async function exclusiveService(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior, tax_rate_id)
     VALUES (?, ?, 'service', 'month', 'active', 'public', 0, 'EUR', '50.00', 'exclusive', ?)`,
    [gymId, `Locker ${uniq()}`, taxRateId]);
  return insertId;
}

/** Staff buy the Product with the adjustment and take the first payment in cash; the event's id. */
async function buyAndPay(memberId: number, productId: number, adjustment: Record<string, unknown>): Promise<number> {
  const buy = await request.post(`/members/${memberId}/product-purchases`).set(h())
    .send({ product_id: productId, ...adjustment });
  expect(buy.status).toBe(201);
  const pay = await request.post(`/product-sets/${buy.body.product_set_id}/pay`).set(h()).send({ method: 'cash' });
  expect(pay.status).toBeLessThan(300);
  const { rows } = await db.query<any>(
    `SELECT id FROM billing_events WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded'`,
    [gymId, buy.body.product_set_id]);
  expect(rows).toHaveLength(1);
  return Number(rows[0].id);
}

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-4563';
  gymId = await createTestGym('Manual Adjustment Figure Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Manual Adjustment Other Gym');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO tax_rates (gym_id, name, rate_percent, is_system, status) VALUES (?, 'VAT 21%', 21, 0, 'active')`, [gymId]);
  taxRateId = insertId;
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  for (const g of [gymId, otherGymId]) {
    await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM billing_events WHERE gym_id = ?', [g]);
  }
  await cleanupTestGyms();
  await db.end();
});

describe('manual adjustment figure on Billing Event lines (#4563)', () => {
  it('stores and reports the typed VAT-inclusive Fixed Discount beside the net figure it priced with', async () => {
    const m = await member();
    const eventId = await buyAndPay(m.id, await exclusiveService(),
      { direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 10 });

    const { rows } = await db.query<any>(
      `SELECT r.reason_type, r.reason_code, r.action, r.value, r.gross_value
         FROM billing_event_lines bel JOIN billing_event_line_reasons r ON r.billing_event_line_id = bel.id
        WHERE bel.billing_event_id = ?`, [eventId]);
    expect(rows).toEqual([{
      reason_type: 'manual_adjustment', reason_code: 'direct_fixed_discount', action: 'fixed_discount',
      value: '8.26', gross_value: '10.00',
    }]);

    const admin = await request.get(`/payments/billing-events/${eventId}`).set(h());
    expect(admin.status).toBe(200);
    expect(admin.body.lines[0].reasons).toEqual([expect.objectContaining({
      type: 'manual_adjustment', code: 'direct_fixed_discount', action: 'fixed_discount', gross_value: 10,
    })]);

    asMember(m.clerk);
    const own = await request.get('/me/billing-events').set(h());
    expect(own.status).toBe(200);
    const ev = own.body.items.find((e: any) => Number(e.id) === eventId);
    expect(ev.lines[0].reasons).toEqual([expect.objectContaining({
      type: 'manual_adjustment', code: 'direct_fixed_discount', action: 'fixed_discount', gross_value: 10,
    })]);
  });

  it('records a Fixed Price with its typed figure, and no figure on a percentage', async () => {
    const reasonOf = async (adjustment: Record<string, unknown>) => {
      const eventId = await buyAndPay((await member()).id, await exclusiveService(), adjustment);
      return (await request.get(`/payments/billing-events/${eventId}`).set(h())).body.lines[0].reasons;
    };
    expect(await reasonOf({ direct_adjustment_action: 'fixed_price', direct_adjustment_value: 25 }))
      .toEqual([expect.objectContaining({ code: 'direct_fixed_price', action: 'fixed_price', gross_value: 25 })]);
    const percent = await reasonOf({ direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 10 });
    expect(percent).toEqual([expect.objectContaining({ code: 'direct_discount', action: 'percentage_discount', value: 10 })]);
    expect(percent[0]).not.toHaveProperty('gross_value');
  });

  it("does not report another gym's Billing Event", async () => {
    const eventId = await buyAndPay((await member()).id, await exclusiveService(),
      { direct_adjustment_action: 'fixed_discount', direct_adjustment_value: 10 });
    const res = await request.get(`/payments/billing-events/${eventId}`).set(h(() => otherGymId));
    expect(res.status).toBe(404);
  });
});
