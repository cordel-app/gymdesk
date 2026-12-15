// #4397 stage 3 — a Product may be created and saved with its Name only in the staff member's
// language (the owner's Option A): English stays empty, no language's text is copied into
// another, and a gym may hold several Products with no English name. A Product named in no
// language at all is still refused.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': 'es' });

async function stored(id: number) {
  const { rows: [product] } = await db.query<any>('SELECT name, description FROM products WHERE id = ?', [id]);
  const { rows: tr } = await db.query<any>(
    'SELECT locale, name, description FROM product_translations WHERE product_id = ? ORDER BY locale', [id]);
  return { product, tr: Object.fromEntries(tr.map((t: any) => [t.locale, { name: t.name, description: t.description }])) };
}

async function createSpanish(name: string) {
  return request.post('/products').set(h()).send({
    name: '', type: 'merchandise', amount: 10, billing_frequency: 'once', description: null,
    translations: { es: { name, description: `${name} descripción` }, ca: { name: '', description: null } },
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Product Empty Base Name Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /products', () => {
  it('stores a Name given only in Spanish as Spanish, with English empty', async () => {
    const name = uniq('Camiseta');
    const res = await createSpanish(name);
    expect(res.status).toBe(201);
    const { product, tr } = await stored(res.body.id);
    expect(product.name).toBe('');
    expect(product.description).toBeNull();
    expect(tr.es).toEqual({ name, description: `${name} descripción` });
    expect(tr.ca).toBeUndefined();
  });

  it('lets one gym hold several Products with no English name', async () => {
    expect((await createSpanish(uniq('Toalla'))).status).toBe(201);
    expect((await createSpanish(uniq('Botella'))).status).toBe(201);
  });

  it('refuses a Product named in no language', async () => {
    const res = await request.post('/products').set(h()).send({
      name: '  ', type: 'merchandise', translations: { es: { name: '', description: null } },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('name is required');
    const missing = await request.post('/products').set(h()).send({ type: 'merchandise' });
    expect(missing.status).toBe(400);
  });
});

describe('PUT /products/:id', () => {
  it('edits Spanish without touching English or Catalan', async () => {
    const res = await request.post('/products').set(h()).send({
      name: uniq('Towel'), type: 'merchandise', translations: { ca: { name: 'Tovallola', description: null } },
    });
    expect(res.status).toBe(201);
    const before = await stored(res.body.id);
    const put = await request.put(`/products/${res.body.id}`).set(h()).send({
      type: 'merchandise', translations: { es: { name: 'Toalla', description: null } },
    });
    expect(put.status).toBe(200);
    const after = await stored(res.body.id);
    expect(after.product.name).toBe(before.product.name);
    expect(after.tr.ca).toEqual({ name: 'Tovallola', description: null });
    expect(after.tr.es).toEqual({ name: 'Toalla', description: null });
  });

  it('accepts an emptied English Name while another language names the Product', async () => {
    const res = await request.post('/products').set(h()).send({
      name: uniq('Bottle'), type: 'merchandise', translations: { es: { name: 'Botella', description: null } },
    });
    const put = await request.put(`/products/${res.body.id}`).set(h()).send({ name: '', type: 'merchandise' });
    expect(put.status).toBe(200);
    expect((await stored(res.body.id)).product.name).toBe('');
  });

  it('refuses a save that leaves the Product named in no language, and rolls it back', async () => {
    const res = await createSpanish(uniq('Mochila'));
    const name = (await stored(res.body.id)).tr.es.name;
    const put = await request.put(`/products/${res.body.id}`).set(h()).send({
      name: '', type: 'merchandise', amount: 99, translations: { es: { name: '', description: null } },
    });
    expect(put.status).toBe(400);
    const after = await stored(res.body.id);
    expect(after.tr.es?.name).toBe(name);
    const { rows: [row] } = await db.query<any>('SELECT amount FROM products WHERE id = ?', [res.body.id]);
    expect(Number(row.amount)).toBe(10);
  });
});

describe('POST /products/:id/duplicate', () => {
  it('keeps an empty English Name on the copy and prefixes its other names', async () => {
    const name = uniq('Gorra');
    const res = await createSpanish(name);
    const dup = await request.post(`/products/${res.body.id}/duplicate`).set(h()).send({});
    expect(dup.status).toBe(201);
    const copy = await stored(dup.body.id);
    expect(copy.product.name).toBe('');
    expect(copy.tr.es.name).toBe(`Copy of ${name}`);
  });

  it('still prefixes a Product with an English name', async () => {
    const name = uniq('Cap');
    const res = await request.post('/products').set(h()).send({ name, type: 'merchandise' });
    const dup = await request.post(`/products/${res.body.id}/duplicate`).set(h()).send({});
    expect(dup.status).toBe(201);
    expect((await stored(dup.body.id)).product.name).toBe(`Copy of ${name}`);
  });
});
