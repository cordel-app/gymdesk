// #3168 — confirming a Promotion that requires other Products adds them with the chosen
// Product, and the Products table's own read (`GET /members/:id/products`) lists every one of
// them, with the Promotion, straight after the confirmed save. Without the confirmation nothing
// is written. Integration against real MySQL; nothing is charged.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// #3636: only the payment provider is stubbed (the staff Pay of a required draft).
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => ({
      createPaymentRequest: async (p: { orderId: string }) => ({
        providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
      }),
    }),
  };
});

import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function product(name: string, frequency = 'once'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', ?, 'active', 'public', 0, 'EUR', '40.00', 'inclusive')`, [gymId, name, frequency]);
  return Number(insertId);
}

async function promotionRequiring(productIds: number[], table = 'promotion_oneoff'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, applies_to, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 'product', 1, 0, 0, 6, 0)`, [gymId, `Promo-${uniq()}`]);
  for (const id of productIds) {
    await db.query(
      `INSERT INTO ${table} (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`, requirement)
       VALUES (?, ?, ?, 1, 'percentage_discount', 50, 'mandatory')`, [gymId, insertId, id]);
  }
  return Number(insertId);
}

/** A Product Promotion discounting `selected` and requiring `required` with a *No promotion* grant (#3636). */
async function promotionRequiringNoBenefit(selected: number, required: number, requiredTable = 'promotion_oneoff'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, applies_to, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 'product', 1, 0, 0, 6, 0)`, [gymId, `Promo-${uniq()}`]);
  await db.query(
    `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`, requirement)
     VALUES (?, ?, ?, 1, 'percentage_discount', 50, 'mandatory')`, [gymId, insertId, selected]);
  await db.query(
    `INSERT INTO ${requiredTable} (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`, requirement)
     VALUES (?, ?, ?, 1, 'no_benefit', NULL, 'mandatory')`, [gymId, insertId, required]);
  return Number(insertId);
}

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Req Member', `req-${uniq()}@t.com`]);
  return Number(insertId);
}

beforeAll(async () => {
  gymId = await createTestGym('Required Products Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('#3168 a Promotion with required Products', () => {
  it('adds nothing until confirmed, then the list shows the chosen and the required Product with the Promotion', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const registration = await product(`Registration-${uniq()}`);
    const promo = await promotionRequiring([insurance, registration]);
    const base = `/members/${m}/product-purchases`;

    const refused = await auth(request.post(base)).send({ product_id: insurance, promotion_ids: [promo], draft: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('promotion_requires_products');
    expect((await auth(request.get(`/members/${m}/products`))).body.items).toEqual([]);

    const saved = await auth(request.post(base)).send({ product_id: insurance, promotion_ids: [promo], draft: true, confirm_required_products: true });
    expect(saved.status).toBe(201);

    const list = await auth(request.get(`/members/${m}/products`));
    expect(list.status).toBe(200);
    const rows = list.body.items as any[];
    expect(rows.map((r) => r.product_id).sort()).toEqual([insurance, registration].sort());
    for (const r of rows) {
      expect(r.status).toBe('in_cart');
      expect(r.promotions.map((p: any) => p.promotion_id)).toEqual([promo]);
    }
  });

  it('edit (one-time line): ticking the Promotion is refused until confirmed, then the required Product is listed with it', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const registration = await product(`Registration-${uniq()}`);
    const promo = await promotionRequiring([insurance, registration]);
    const base = `/members/${m}/product-purchases`;
    const created = await auth(request.post(base)).send({ product_id: insurance, promotion_ids: [], draft: true });
    expect(created.status).toBe(201);
    const lineId = created.body.purchaseId as number;

    const refused = await auth(request.put(`${base}/${lineId}`)).send({ promotion_ids: [promo] });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('promotion_requires_products');
    expect(((await auth(request.get(`/members/${m}/products`))).body.items as any[]).map((r) => r.product_id)).toEqual([insurance]);

    const saved = await auth(request.put(`${base}/${lineId}`)).send({ promotion_ids: [promo], confirm_required_products: true });
    expect(saved.status).toBe(200);
    const rows = (await auth(request.get(`/members/${m}/products`))).body.items as any[];
    expect(rows.map((r) => r.product_id).sort()).toEqual([insurance, registration].sort());
    for (const r of rows) expect(r.promotions.map((p: any) => p.promotion_id)).toEqual([promo]);

    // A quantity edit of the line that already holds the Promotion asks nothing again.
    const again = (rows.find((r) => r.product_id === insurance)).id;
    expect((await auth(request.put(`${base}/${again}`)).send({ promotion_ids: [promo], quantity: 2 })).status).toBe(200);
  });

  it('edit (recurring line): the confirmed edit adds the required Product to the cart', async () => {
    const m = await member();
    const locker = await product(`Locker-${uniq()}`, 'month');
    const towel = await product(`Towel-${uniq()}`, 'month');
    const promo = await promotionRequiring([locker, towel], 'promotion_periodical');
    const base = `/members/${m}/product-purchases`;
    const created = await auth(request.post(base)).send({ product_id: locker, promotion_ids: [] });
    expect(created.status).toBeLessThan(300);
    const line = ((await auth(request.get(`/members/${m}/products`))).body.items as any[]).find((r) => r.product_id === locker);
    const lineId = line.draft_line_id ?? line.id;

    const refused = await auth(request.put(`${base}/recurring/${lineId}`)).send({ promotion_ids: [promo] });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('promotion_requires_products');

    const saved = await auth(request.put(`${base}/recurring/${lineId}`)).send({ promotion_ids: [promo], confirm_required_products: true });
    expect(saved.status).toBe(200);
    const ids = ((await auth(request.get(`/members/${m}/products`))).body.items as any[]).map((r) => r.product_id);
    expect(ids.sort()).toEqual([locker, towel].sort());
  });

  it('#3636: a required Product whose grant is No promotion is added with the Promotion and its own price', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const clase = await product(`Clase-${uniq()}`);
    const promo = await promotionRequiringNoBenefit(insurance, clase);
    const base = `/members/${m}/product-purchases`;

    const saved = await auth(request.post(base)).send({ product_id: insurance, promotion_ids: [promo], draft: true, confirm_required_products: true });
    expect(saved.status).toBe(201);

    const rows = (await auth(request.get(`/members/${m}/products`))).body.items as any[];
    expect(rows.map((r) => r.product_id).sort()).toEqual([insurance, clase].sort());
    const ins = rows.find((r) => r.product_id === insurance);
    const cls = rows.find((r) => r.product_id === clase);
    expect(ins.promotions.map((p: any) => p.promotion_id)).toEqual([promo]);
    expect(Number(ins.amount)).toBe(20);
    expect(cls.promotions.map((p: any) => p.promotion_id)).toEqual([promo]);
    expect(Number(cls.amount)).toBe(40);

    // Staff Pay of the required draft keeps the association rather than refusing it.
    const paid = await auth(request.post(`${base}/${cls.id}/pay`)).send({});
    expect(paid.status).toBeLessThan(300);
  });

  it('#3636: a recurring required Product with a No promotion grant is added to the cart', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const towel = await product(`Towel-${uniq()}`, 'month');
    const promo = await promotionRequiringNoBenefit(insurance, towel, 'promotion_periodical');
    const saved = await auth(request.post(`/members/${m}/product-purchases`))
      .send({ product_id: insurance, promotion_ids: [promo], draft: true, confirm_required_products: true });
    expect(saved.status).toBe(201);
    const rows = (await auth(request.get(`/members/${m}/products`))).body.items as any[];
    expect(rows.map((r) => r.product_id).sort()).toEqual([insurance, towel].sort());
  });

  it('#3636: a No promotion grant on the selected Product itself is still refused', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const clase = await product(`Clase-${uniq()}`);
    const promo = await promotionRequiringNoBenefit(insurance, clase);
    const refused = await auth(request.post(`/members/${m}/product-purchases`))
      .send({ product_id: clase, promotion_ids: [promo], draft: true, confirm_required_products: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('promotion_not_applicable');
    expect((await auth(request.get(`/members/${m}/products`))).body.items).toEqual([]);
  });

  it('#3236: the quote names each required Product with its image and the Promotion that requires it', async () => {
    const m = await member();
    const insurance = await product(`Insurance-${uniq()}`);
    const registration = await product(`Registration-${uniq()}`);
    await db.query(
      `UPDATE products SET description = 'Annual registration', image_url = 'https://cdn.test/r.webp',
              image_thumbnail_url = 'https://cdn.test/r-thumbnail.webp' WHERE id = ?`, [registration]);
    const promo = await promotionRequiring([insurance, registration]);
    await db.query(`UPDATE promotions SET description = 'Half price', image_thumbnail_url = 'https://cdn.test/p-thumbnail.webp' WHERE id = ?`, [promo]);

    const quote = await auth(request.post(`/members/${m}/product-purchases/quote`)).send({ product_id: insurance, promotion_ids: [promo] });
    expect(quote.status).toBe(200);
    expect(quote.body.required_products).toHaveLength(1);
    const [req] = quote.body.required_products;
    expect(req).toMatchObject({
      id: registration, description: 'Annual registration',
      image_url: 'https://cdn.test/r.webp', image_thumbnail_url: 'https://cdn.test/r-thumbnail.webp',
    });
    expect(req.required_by).toEqual([expect.objectContaining({
      id: promo, description: 'Half price', image_thumbnail_url: 'https://cdn.test/p-thumbnail.webp',
    })]);
  });
});
