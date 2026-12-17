// #4578 — the Mandatory Products register (the Member card's Products tab) and Home's "Members
// without mandatory product" card name each Product in the language of the Member the row is
// about (`members.preferred_locale`), else the viewer's, else the Product's fallback name.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request,
} from './helpers';

let gym: string;
let insuranceId: number;
let licenceId: number;
let spanish: number;
let catalan: number;
let noPreference: number;
let seq = 0;

async function member(name: string, locale: string | null): Promise<number> {
  seq += 1;
  const m = await db.query('INSERT INTO members (gym_id, name, email, preferred_locale) VALUES (?, ?, ?, ?)',
    [gym, name, `mpl-${seq}-${Date.now()}@example.com`, locale]);
  return Number(m.insertId);
}

async function mandatoryProduct(name: string, translations: Record<string, string>): Promise<number> {
  const r = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, mandatory)
     VALUES (?, ?, 'service', '10.00', 'EUR', 'month', 'active', 0, 1)`, [gym, name]);
  const id = Number(r.insertId);
  for (const [locale, n] of Object.entries(translations)) {
    await db.query('INSERT INTO product_translations (product_id, locale, name) VALUES (?, ?, ?)', [id, locale, n]);
  }
  return id;
}

beforeAll(async () => {
  gym = await createTestGym('Mandatory Names Locale');
  await createTestMembership(gym, 'admin');
  insuranceId = await mandatoryProduct('Insurance', { es: 'Seguro', ca: 'Assegurança' });
  // No Catalan name: a Catalan member falls back to English.
  licenceId = await mandatoryProduct('Licence', { es: 'Licencia' });
  spanish = await member('Ana', 'es');
  catalan = await member('Bernat', 'ca');
  noPreference = await member('Carla', null);
  await createTestFamily(gym, spanish, [catalan, noPreference]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const nameOf = (items: any[], productId: number, memberId: number) =>
  items.find((r) => r.product.id === productId && r.member.id === memberId)?.product.name;

describe('GET /members/:id/mandatory-products names each Product in its Member\'s language (#4578)', () => {
  const get = (memberId: number, locale: string) =>
    request.get(`/members/${memberId}/mandatory-products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).set('x-locale', locale);

  it('different members of one family read one Product under different names', async () => {
    const res = await get(spanish, 'en');
    expect(res.status).toBe(200);
    expect(nameOf(res.body.items, insuranceId, spanish)).toBe('Seguro');
    expect(nameOf(res.body.items, insuranceId, catalan)).toBe('Assegurança');
    // No preference: the viewer's language.
    expect(nameOf(res.body.items, insuranceId, noPreference)).toBe('Insurance');
  });

  it('a missing translation falls back to the Product\'s English name', async () => {
    const res = await get(catalan, 'en');
    expect(nameOf(res.body.items, licenceId, catalan)).toBe('Licence');
    expect(nameOf(res.body.items, licenceId, spanish)).toBe('Licencia');
  });

  it('a member with no preference follows the staff member\'s language', async () => {
    const res = await get(noPreference, 'es');
    expect(nameOf(res.body.items, insuranceId, noPreference)).toBe('Seguro');
    // A member's own preference wins over the viewer's.
    expect(nameOf(res.body.items, insuranceId, catalan)).toBe('Assegurança');
  });

  it('leaves ids and statuses as they were', async () => {
    const res = await get(spanish, 'en');
    expect(res.body.items).toHaveLength(6);
    for (const r of res.body.items) expect(r.status).toBe('missing');
    expect(new Set(res.body.items.map((r: any) => r.product.id))).toEqual(new Set([insuranceId, licenceId]));
  });
});

describe('GET /dashboard/home names each out-of-date Member\'s Products in their language (#4578)', () => {
  it('lists every member with their own Product names', async () => {
    const res = await request.get('/dashboard/home')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).set('x-locale', 'en');
    expect(res.status).toBe(200);
    const items = res.body.unpaid_mandatory_products.items as any[];
    const names = (memberId: number) =>
      Object.fromEntries(items.find((i) => i.member_id === memberId).products.map((p: any) => [p.product_id, p.product_name]));
    expect(names(spanish)).toEqual({ [insuranceId]: 'Seguro', [licenceId]: 'Licencia' });
    expect(names(catalan)).toEqual({ [insuranceId]: 'Assegurança', [licenceId]: 'Licence' });
    expect(names(noPreference)).toEqual({ [insuranceId]: 'Insurance', [licenceId]: 'Licence' });
  });
});
