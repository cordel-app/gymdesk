// #3620 — a Promotion's enrollment status (Public / Staff Only), and the rule
// that a Public Product Promotion may not carry a Mandatory line whose Product
// is Staff Only. Each of the three writes that could introduce the conflict is
// refused with a 409 and leaves both rows as they were; the Members App offers
// only Public Promotions.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const CONFLICT = 'staff_only_mandatory_product_in_public_promotion';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const asAdmin = (gid = gymId) => ({
  put: (url: string) => request.put(url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid),
  post: (url: string) => request.post(url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid),
  get: (url: string) => request.get(url).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid),
});

async function createProduct(enrollment: 'public' | 'staff_only', name = `Locker ${uniq()}`): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'other', 'once', 'active', ?, 'EUR', '40.00', 'inclusive')`,
    [gymId, name, enrollment],
  );
  return insertId;
}

async function createPromotion(
  enrollment: 'public' | 'staff_only', appliesTo: 'product' | 'membership_plan' = 'product',
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, enrollment_status, applies_to,
        stackable, only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', ?, ?, 1, 0, 0, 6, 0)`,
    [gymId, `Promo ${uniq()}`, enrollment, appliesTo],
  );
  return insertId;
}

async function grant(promotionId: number, productId: number, requirement: 'mandatory' | 'optional') {
  await db.query(
    `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`, requirement)
     VALUES (?, ?, ?, 1, 'percentage_discount', 50, ?)`,
    [gymId, promotionId, productId, requirement],
  );
}

const promotionEnrollment = async (id: number) =>
  (await db.query<any>('SELECT enrollment_status FROM promotions WHERE id = ?', [id])).rows[0].enrollment_status;
const productEnrollment = async (id: number) =>
  (await db.query<any>('SELECT enrollment_status FROM products WHERE id = ?', [id])).rows[0].enrollment_status;
const lines = async (promotionId: number) =>
  (await db.query<any>('SELECT product_id, requirement FROM promotion_oneoff WHERE promotion_id = ? ORDER BY product_id', [promotionId])).rows;

beforeAll(async () => {
  gymId = await createTestGym('Promotion Enrollment Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the enrollment_status field', () => {
  it('is created Public by default, accepts Staff Only and refuses an unknown value', async () => {
    const created = await asAdmin().post('/promotions').send({ name: `New ${uniq()}`, starts_at: '2026-01-01', ends_at: '2099-01-01' });
    expect(created.status).toBe(201);
    expect(created.body.enrollment_status).toBe('public');

    const staff = await asAdmin().post('/promotions')
      .send({ name: `Staff ${uniq()}`, starts_at: '2026-01-01', ends_at: '2099-01-01', enrollment_status: 'staff_only' });
    expect(staff.body.enrollment_status).toBe('staff_only');

    const bad = await asAdmin().put(`/promotions/${created.body.id}`).send({ enrollment_status: 'hidden' });
    expect(bad.status).toBe(400);
  });

  it('is independent of the lifecycle status, and kept by a PUT that does not name it', async () => {
    const id = await createPromotion('staff_only');
    const res = await asAdmin().put(`/promotions/${id}`).send({ lifecycle_status: 'inactive' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lifecycle_status: 'inactive', enrollment_status: 'staff_only' });
  });

  it('is reported by the list', async () => {
    const id = await createPromotion('staff_only');
    const res = await asAdmin().get('/promotions?limit=100');
    const rows = res.body.data ?? res.body.rows ?? res.body;
    expect(rows.find((r: any) => r.id === id)?.enrollment_status).toBe('staff_only');
  });
});

describe('case 1 — a Mandatory Staff Only Product added to a Public Product Promotion', () => {
  it('is refused, and the stored lines are unchanged', async () => {
    const promotionId = await createPromotion('public');
    const publicProduct = await createProduct('public');
    const staffProduct = await createProduct('staff_only', 'Staff Locker');
    await grant(promotionId, publicProduct, 'mandatory');

    const res = await asAdmin().put(`/promotions/${promotionId}/oneoff-benefits`).send({
      items: [{ product_id: publicProduct, quantity: 1 }, { product_id: staffProduct, quantity: 1, requirement: 'mandatory' }],
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(CONFLICT);
    expect(res.body.conflicts).toEqual([expect.objectContaining({ promotion_id: promotionId, product_id: staffProduct, product_name: 'Staff Locker' })]);
    expect(await lines(promotionId)).toEqual([{ product_id: publicProduct, requirement: 'mandatory' }]);
  });

  it('is refused when the line names no Requirement (it defaults to Mandatory)', async () => {
    const promotionId = await createPromotion('public');
    const staffProduct = await createProduct('staff_only');
    const res = await asAdmin().put(`/promotions/${promotionId}/oneoff-benefits`).send({ items: [{ product_id: staffProduct, quantity: 1 }] });
    expect(res.status).toBe(409);
  });

  it('is allowed as an Optional line, on a Staff Only Promotion, and on a Membership Plan Promotion', async () => {
    const staffProduct = await createProduct('staff_only');
    const optional = await createPromotion('public');
    expect((await asAdmin().put(`/promotions/${optional}/oneoff-benefits`)
      .send({ items: [{ product_id: staffProduct, quantity: 1, requirement: 'optional' }] })).status).toBe(200);
    const staffOnly = await createPromotion('staff_only');
    expect((await asAdmin().put(`/promotions/${staffOnly}/oneoff-benefits`)
      .send({ items: [{ product_id: staffProduct, quantity: 1, requirement: 'mandatory' }] })).status).toBe(200);
    const planPromo = await createPromotion('public', 'membership_plan');
    expect((await asAdmin().put(`/promotions/${planPromo}/oneoff-benefits`)
      .send({ items: [{ product_id: staffProduct, quantity: 1, requirement: 'mandatory' }] })).status).toBe(200);
  });
});

describe('case 2 — a line changed to Mandatory, or its Product changed to Staff Only', () => {
  it('refuses switching an Optional Staff Only line to Mandatory', async () => {
    const promotionId = await createPromotion('public');
    const staffProduct = await createProduct('staff_only');
    await grant(promotionId, staffProduct, 'optional');
    const res = await asAdmin().put(`/promotions/${promotionId}/oneoff-benefits`)
      .send({ items: [{ product_id: staffProduct, quantity: 1, requirement: 'mandatory' }] });
    expect(res.status).toBe(409);
    expect(await lines(promotionId)).toEqual([{ product_id: staffProduct, requirement: 'optional' }]);
  });

  it('refuses making a Mandatory line’s Product Staff Only, keeping it Public', async () => {
    const promotionId = await createPromotion('public');
    const productId = await createProduct('public');
    await grant(promotionId, productId, 'mandatory');
    const res = await asAdmin().put(`/products/${productId}`).send({ enrollment_status: 'staff_only' });
    expect(res.status).toBe(409);
    expect(res.body.conflicts[0]).toMatchObject({ promotion_id: promotionId, product_id: productId });
    expect(await productEnrollment(productId)).toBe('public');
  });

  it('allows the Product to become Staff Only when its line is Optional', async () => {
    const promotionId = await createPromotion('public');
    const productId = await createProduct('public');
    await grant(promotionId, productId, 'optional');
    expect((await asAdmin().put(`/products/${productId}`).send({ enrollment_status: 'staff_only' })).status).toBe(200);
  });
});

describe('case 3 — a Product Promotion changed from Staff Only to Public', () => {
  it('is refused while it carries a Mandatory Staff Only Product', async () => {
    const promotionId = await createPromotion('staff_only');
    const staffProduct = await createProduct('staff_only');
    await grant(promotionId, staffProduct, 'mandatory');
    const res = await asAdmin().put(`/promotions/${promotionId}`).send({ enrollment_status: 'public', name: 'Renamed' });
    expect(res.status).toBe(409);
    expect(await promotionEnrollment(promotionId)).toBe('staff_only');
    expect((await db.query<any>('SELECT name FROM promotions WHERE id = ?', [promotionId])).rows[0].name).not.toBe('Renamed');
  });

  it('is refused when a Public Membership Plan Promotion is re-targeted to Products', async () => {
    const promotionId = await createPromotion('public', 'membership_plan');
    await grant(promotionId, await createProduct('staff_only'), 'mandatory');
    expect((await asAdmin().put(`/promotions/${promotionId}`).send({ applies_to: 'product' })).status).toBe(409);
  });

  it('does not refuse an unrelated edit of a Promotion that already held the conflict', async () => {
    const promotionId = await createPromotion('public');
    await grant(promotionId, await createProduct('staff_only'), 'mandatory');
    expect((await asAdmin().put(`/promotions/${promotionId}`).send({ name: `Legacy ${uniq()}` })).status).toBe(200);
  });
});

describe('the Members App offers Public Promotions only', () => {
  it('hides a Staff Only Product Promotion from GET /me/products and refuses it on purchase', async () => {
    const clerk = `pes-member-${uniq()}`;
    await createTestMembership(gymId, 'member', clerk);
    await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
      [gymId, 'Enrollment Member', `pes-${uniq()}@test.com`, clerk]);
    const productId = await createProduct('public', 'Offered Pass');
    const publicPromo = await createPromotion('public');
    const staffPromo = await createPromotion('staff_only');
    await grant(publicPromo, productId, 'mandatory');
    await grant(staffPromo, productId, 'mandatory');

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const res = await request.get('/me/products').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === productId);
    expect(item.promotions.map((p: any) => p.promotion_id)).toEqual([publicPromo]);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const buy = await request.post(`/me/products/${productId}/purchase`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ promotion_id: staffPromo });
    expect(buy.status).toBe(409);
  });
});
