// #3847 — `GET /members/:id/products` lists the Products a member no longer holds under
// `past_items` (one-time purchases whose validity or cancellation has run out, recurring lines
// of the Active set whose End Date has passed) and every other row under `items`, never both.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';
import { legacyProductInsert } from './legacyProductFixture';

let gymId: string;
let memberId: number;
let productId: number;
const ids: Record<string, number> = {};

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function oneOff(name: string, status: string, validUntil: string | null, cancelledOn: string | null): Promise<number> {
  return (await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
        amount, currency, valid_until, cancelled_on, created_by)
     VALUES (?, ?, ?, ?, ?, 'other', 'month', '30.00', 'EUR', ?, ?, 'Test')`,
    [gymId, memberId, productId, status, name, validUntil, cancelledOn])).insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('Past products gym');
  await createTestMembership(gymId, 'admin');
  memberId = (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Past Member', `pp-${Date.now()}@test.com`])).insertId;
  productId = (await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, 'Locker', 'other', 'month', 'active', 'public', 0, 'EUR', '30.00', 'inclusive')`, [gymId])).insertId;

  ids.current = await oneOff('Current pass', 'active', '2099-12-31', null);
  ids.expired = await oneOff('Expired pass', 'active', '2020-01-31', null);
  ids.cancelledPast = await oneOff('Cancelled pass', 'active', '2020-02-29', '2020-02-10');
  ids.cancelledFuture = await oneOff('Cancelling pass', 'active', '2099-12-31', '2020-02-10');
  ids.unpaid = await oneOff('Unpaid pass', 'cancelled', null, null);

  const set = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', '2020-01-01')`,
    [gymId, memberId]);
  for (const [name, endsAt] of [['Open line', null], ['Ended line', '2020-06-30']] as const) {
    await legacyProductInsert(`INSERT INTO member_products_recurrent_snapshot
         (gym_id, product_set_id, product_id, quantity, starts_at, ends_at, item_name, item_type,
          item_billing_frequency, unit_price)
       VALUES (?, ?, ?, 1, '2020-01-01', ?, ?, 'other', 'month', 10.00)`,
      [gymId, set.insertId, productId, endsAt, name]);
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /members/:id/products — Past Products (#3847)', () => {
  it('splits the purchases into current and past, each row in exactly one list', async () => {
    const res = await auth(request.get(`/members/${memberId}/products`));
    expect(res.status).toBe(200);
    const current = (res.body.items as any[]).map((i) => i.product_name).sort();
    const past = (res.body.past_items as any[]).map((i) => i.product_name);

    // #3847 (reopened): an unpaid attempt ('Unpaid pass') is in neither list.
    expect(current).toEqual(['Cancelling pass', 'Current pass', 'Open line']);
    // Newest end first: the ended line (2020-06-30), then the cancelled (2020-02-29) and expired (2020-01-31) passes.
    expect(past).toEqual(['Ended line', 'Cancelled pass', 'Expired pass']);
  });

  it('lists a purchase whose payment never completed in neither section (#3847 reopened)', async () => {
    const res = await auth(request.get(`/members/${memberId}/products`));
    const all = [...res.body.items, ...res.body.past_items] as any[];
    expect(all.find((i) => i.id === ids.unpaid)).toBeUndefined();
  });

  it('reports a held, cancelled pass under Past Products with its effective end date', async () => {
    const res = await auth(request.get(`/members/${memberId}/products`));
    const pass = (res.body.past_items as any[]).find((i) => i.id === ids.cancelledPast);
    expect(pass).toMatchObject({ valid_until: '2020-02-29', cancelled_on: '2020-02-10' });
  });

  it('reports an ended recurring line read-only, with its End Date', async () => {
    const res = await auth(request.get(`/members/${memberId}/products`));
    const line = (res.body.past_items as any[]).find((i) => i.product_name === 'Ended line');
    expect(line).toMatchObject({
      source: 'recurring', status: 'cancelled', ends_at: '2020-06-30',
      can_cancel_immediately: false, draft_line_id: null,
    });
  });
});

describe('GET /members/:id/products — the Product description the thumbnail modal shows (#4364)', () => {
  beforeAll(async () => {
    await db.query(`UPDATE products SET description = 'A locker for the month', image_url = 'https://img.test/locker.webp' WHERE id = ?`, [productId]);
    await db.query(
      `INSERT INTO product_translations (product_id, locale, name, description) VALUES (?, 'es', 'Taquilla', 'Una taquilla para el mes')`,
      [productId]);
  });

  const current = async (locale?: string) => {
    const req = auth(request.get(`/members/${memberId}/products`));
    const res = await (locale ? req.set('x-locale', locale) : req);
    expect(res.status).toBe(200);
    return (res.body.items as any[]).find((i) => i.id === ids.current);
  };

  it('reports the description in the request locale, with the image', async () => {
    expect(await current('es')).toMatchObject({
      product_description: 'Una taquilla para el mes', product_image_url: 'https://img.test/locker.webp',
    });
  });

  it('falls back to the base description for a locale with no translation', async () => {
    expect((await current('ca')).product_description).toBe('A locker for the month');
    expect((await current('en')).product_description).toBe('A locker for the month');
  });

  it('falls back to the base description when the translation is blank', async () => {
    await db.query(`UPDATE product_translations SET description = '' WHERE product_id = ? AND locale = 'es'`, [productId]);
    expect((await current('es')).product_description).toBe('A locker for the month');
  });
});
