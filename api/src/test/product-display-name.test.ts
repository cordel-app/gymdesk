// #4397 stage 2 — a Product with no English Name (the owner's Option A) is named on every read by
// the viewer's language, else English, else the first language with a name in alphabetical order,
// and a snapshot line frozen from it carries that fallback name, never a blank one. The base
// column stays empty: nothing copies a language into it.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
let memberUser: string;
let memberId: number;
let productId: number;
let planId: number;
let esName: string;
let caName: string;
const h = (locale: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': locale });
function asMember() { vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUser } as any); }

beforeAll(async () => {
  gymId = await createTestGym('Product Display Name Gym');
  await createTestMembership(gymId, 'admin');
  memberUser = `prdn-member-${uniq('u')}`;
  memberId = Number((await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'PRDN Member', `${memberUser}@test.com`, memberUser])).insertId);
  await createTestMembership(gymId, 'member', memberUser);

  esName = uniq('Toalla');
  caName = uniq('Tovallola');
  productId = Number((await db.query(
    `INSERT INTO products (gym_id, name, description, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, '', NULL, 'fee', 'once', 'active', 'public', 'EUR', 5, 'inclusive')`, [gymId])).insertId);
  for (const [locale, name] of Object.entries({ es: esName, ca: caName })) {
    await db.query('INSERT INTO product_translations (product_id, locale, name, description) VALUES (?, ?, ?, ?)',
      [productId, locale, name, `${name} description`]);
  }

  planId = Number((await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, uniq('Plan')])).insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
                  VALUES (?, ?, ?, 1, 1)`, [gymId, planId, productId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the Members App catalogue', () => {
  const item = (body: any) => body.items.find((p: any) => Number(p.id) === productId);

  it("names a Product in the member's language", async () => {
    asMember();
    const res = await request.get('/me/products').set(h('es'));
    expect(res.status).toBe(200);
    expect(item(res.body).name).toBe(esName);
  });

  it('falls back to the first language alphabetically when English is empty', async () => {
    asMember();
    const res = await request.get('/me/products').set(h('en'));
    expect(res.status).toBe(200);
    // ca sorts before es.
    expect(item(res.body).name).toBe(caName);
    expect(item(res.body).description).toBe(`${caName} description`);
  });
});

describe("a Membership Plan's benefit section", () => {
  it('names the Product by its fallback name, never blank', async () => {
    const res = await request.get(`/membership-plans/${planId}/oneoff-benefits`).set(h('en'));
    expect(res.status).toBe(200);
    const row = (res.body.items ?? res.body).find((r: any) => Number(r.product_id) === productId);
    expect(row.product_name).toBe(caName);
  });
});

describe('a plan line frozen from the Product', () => {
  it('stores the fallback name and leaves the base column empty', async () => {
    const res = await request.post(`/membership-plans/${planId}/assign`).set(h('es')).send({
      owner_member_id: memberId, beneficiary_member_ids: [memberId], starts_at: '2026-12-01',
    });
    expect(res.status).toBeLessThan(300);
    const { rows } = await db.query<any>(
      'SELECT item_name FROM plan_oneoff_snapshots WHERE gym_id = ? AND product_id = ?', [gymId, productId]);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.item_name).toBe(caName);
    const { rows: base } = await db.query<any>('SELECT name FROM products WHERE id = ?', [productId]);
    expect(base[0].name).toBe('');
  });
});
