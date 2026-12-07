// #3697 stage 6: the Products lists (a gym's own and Cordel's Base Products)
// sort by the clicked header, on the server, so the order holds across filters
// and each value sorts by its own type — Price by the VAT-inclusive figure the
// row shows, Frequency by the length of its period, Units numerically and
// Created At chronologically. The gym list opens in the custom order staff
// set by dragging (#3990, `products.position`).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms } from './helpers';

const P = `Zz3697p${Date.now()}`;
let gymId: string;

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockUser(user: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(user as any);
}

beforeEach(() => { mockUser(regularUser); });

function list(path: string) {
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).expect(200);
}

/** The product names in response order, with the shared prefix dropped. */
const names = (res: { body: Array<{ name: string }> }) => res.body.map((r) => r.name.slice(P.length + 1));
const gymList = (query: string) => list(`/products?q=${P}&${query}`);

beforeAll(async () => {
  gymId = await createTestGym('Product Sort Gym');
  await createTestMembership(gymId);
  const { insertId: rate } = await db.query(
    "INSERT INTO tax_rates (gym_id, name, rate_percent, is_system, status) VALUES (?, 'VAT 21%', 21, 0, 'active')",
    [gymId],
  );
  const insert = (f: {
    name: string; amount: number; behavior: 'inclusive' | 'exclusive'; rate: number | null; freq: string;
    units: number | null; createdAt: string; isSystem: number; status: string;
  }) => db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, enrollment_status,
       is_system, tax_rate_id, tax_behavior, created_at, created_by)
     VALUES (?, ?, 'fee', ?, ?, 'EUR', ?, ?, 'public', ?, ?, ?, ?, 'Test')`,
    [gymId, `${P} ${f.name}`, f.units, f.amount, f.freq, f.status, f.isSystem, f.rate, f.behavior, f.createdAt],
  );
  // Shown prices: Alpha 12.00, Bravo 10 + 21% = 12.10, Charlie 11.00 — the
  // stored amounts (12, 10, 11) would order them differently.
  await insert({ name: 'Alpha', amount: 12, behavior: 'inclusive', rate: null, freq: 'year', units: 10, createdAt: '2026-01-03', isSystem: 0, status: 'active' });
  await insert({ name: 'Bravo', amount: 10, behavior: 'exclusive', rate: Number(rate), freq: 'four_weeks', units: 2, createdAt: '2026-01-01', isSystem: 1, status: 'active' });
  await insert({ name: 'Charlie', amount: 11, behavior: 'inclusive', rate: null, freq: 'once', units: null, createdAt: '2026-01-02', isSystem: 0, status: 'inactive' });

  // #3990: the custom order, unlike every column's.
  for (const [name, position] of [['Charlie', 1], ['Alpha', 2], ['Bravo', 3]] as const) {
    await db.query('UPDATE products SET position = ? WHERE gym_id = ? AND name = ?', [position, gymId, `${P} ${name}`]);
  }

  for (const [name, amount, freq, createdAt] of [
    ['Alpha', 30, 'year', '2026-02-03'], ['Bravo', 10, 'month', '2026-02-01'], ['Charlie', 20, 'once', '2026-02-02'],
  ] as const) {
    await db.query(
      `INSERT INTO base_products (name, type, amount, billing_frequency, status, enrollment_status, tax_behavior, created_at, created_by)
       VALUES (?, 'fee', ?, ?, 'active', 'public', 'inclusive', ?, 'Test')`,
      [`${P} ${name}`, amount, freq, createdAt],
    );
  }
});

afterAll(async () => {
  await db.query('DELETE FROM base_products WHERE name LIKE ?', [`${P}%`]);
  await cleanupTestGyms();
  await db.end();
});

describe('GET /products sorting (#3697)', () => {
  it('opens in the custom order staff set (#3990)', async () => {
    expect(names(await gymList(''))).toEqual(['Charlie', 'Alpha', 'Bravo']);
  });

  it('sorts Name alphabetically once its header is clicked', async () => {
    expect(names(await gymList('sort=name&order=asc'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(names(await gymList('sort=name&order=desc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts Price by the VAT-inclusive figure the row shows', async () => {
    expect(names(await gymList('sort=price&order=asc'))).toEqual(['Charlie', 'Alpha', 'Bravo']);
  });

  it('sorts Frequency by the length of its period, not by the stored word', async () => {
    expect(names(await gymList('sort=frequency&order=asc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts Units numerically and Created At chronologically', async () => {
    expect(names(await gymList('sort=units&order=desc'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(names(await gymList('sort=created_at&order=asc'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts Tax Rate with the rateless rows first', async () => {
    expect(names(await gymList('sort=tax_rate&order=desc'))[0]).toBe('Bravo');
  });

  it('keeps the order when a filter applies', async () => {
    expect(names(await gymList('status=active&sort=price&order=desc'))).toEqual(['Bravo', 'Alpha']);
  });

  it('keeps reading the older dir parameter and ignores an unknown column', async () => {
    expect(names(await gymList('sort=created_at&dir=desc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await gymList('sort=nope'))).toEqual(['Charlie', 'Alpha', 'Bravo']);
  });
});

describe('GET /platform/base-products sorting (#3697)', () => {
  const baseList = (query: string) => list(`/platform/base-products?q=${P}&${query}`);

  it('sorts by name by default and by Price, Frequency or Created At on request', async () => {
    mockUser(superadminUser);
    expect(names(await baseList(''))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(names(await baseList('sort=price&order=asc'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
    expect(names(await baseList('sort=frequency&order=desc'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(names(await baseList('sort=created_at&order=desc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
  });

  it('offers no Tax Rate sort on the Base list', async () => {
    mockUser(superadminUser);
    expect(names(await baseList('sort=tax_rate&order=desc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });
});
