// #3625 — One-time purchase: a Product flagged `one_time_purchase` is bought once in total.
// A paid purchase refuses another (even once expired or cancelled); a purchase whose payment
// never completed does not. Only the provider's `createPaymentRequest` is stubbed.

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

import { cleanupTestGyms, createTestGym, createTestMembership, insertTestPurchase, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let seq = 0;
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const base = (memberId: number) => `/members/${memberId}/product-purchases`;

async function member(): Promise<number> {
  seq += 1;
  return (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, `OTP Member ${seq}`, `otp-${Date.now()}-${seq}@test.com`])).insertId;
}

async function product(name: string, oneTime: 0 | 1): Promise<number> {
  return (await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system,
        currency, amount, tax_behavior, one_time_purchase)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 0, 'EUR', '25.00', 'inclusive', ?)`,
    [gymId, name, oneTime])).insertId;
}

async function purchase(memberId: number, productId: number, status: string, cancelledOn: string | null = null) {
  await insertTestPurchase(
    `INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency, amount, currency, cancelled_on, created_by)
     VALUES (?, ?, ?, ?, 'OTP', 'fee', 'once', 25, 'EUR', ?, 'test')`,
    [gymId, memberId, productId, status, cancelledOn]);
}

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-3625';
  gymId = await createTestGym('One-time Purchase Gym');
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

describe('One-time purchase (#3625)', () => {
  it('refuses a second purchase once the member has paid for one', async () => {
    const m = await member();
    const p = await product('Registration Fee OTP', 1);
    await purchase(m, p, 'active');
    const res = await auth(request.post(base(m))).send({ product_id: p });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('already_purchased');
  });

  it('still refuses after the paid purchase was cancelled', async () => {
    const m = await member();
    const p = await product('App Access OTP', 1);
    await purchase(m, p, 'active', '2026-01-01');
    const res = await auth(request.post(base(m))).send({ product_id: p });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('already_purchased');
  });

  it('allows a purchase when the earlier one never completed its payment', async () => {
    const m = await member();
    const p = await product('Registration Retry OTP', 1);
    await purchase(m, p, 'cancelled');
    const res = await auth(request.post(base(m))).send({ product_id: p });
    expect(res.status).toBe(201);
  });

  it('does not restrict a Product without the flag', async () => {
    const m = await member();
    const p = await product('Towel Rental', 0);
    await purchase(m, p, 'active');
    const res = await auth(request.post(base(m))).send({ product_id: p });
    expect(res.status).toBe(201);
  });

  it('counts only the member’s own purchases', async () => {
    const a = await member();
    const b = await member();
    const p = await product('Registration Per Member OTP', 1);
    await purchase(a, p, 'active');
    const res = await auth(request.post(base(b))).send({ product_id: p });
    expect(res.status).toBe(201);
  });
});
