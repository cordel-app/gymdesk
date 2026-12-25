// #3917 stage 1: Base Themes and gym-owned Themes get a persistent slug on creation, unique per
// owner scope (the Base Themes; each gym), never changed by a rename; migration 535 backfills the
// rows that predate it.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const sendMock = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn().mockImplementation(function () { return { send: sendMock }; }),
  PutObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'put', input }; }),
  GetObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'get', input }; }),
  DeleteObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'delete', input }; }),
  CopyObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'copy', input }; }),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' },
          fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
          emailAddresses: [], primaryEmailAddressId: null,
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const R2_ENV = {
  CLOUDFLARE_R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'test-key-id',
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'test-secret',
  CLOUDFLARE_R2_BUCKET: 'test-bucket',
} as const;
const originalEnv = Object.fromEntries(Object.keys(R2_ENV).map((k) => [k, process.env[k]]));

const RUN = Math.random().toString(36).slice(2, 8);
const PREFIX = `ThSlug ${RUN}`;
const SLUG = `thslug-${RUN}`;
let gymA: string;
let gymB: string;

const auth = (gym?: string) => (gym ? { Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym } : { Authorization: TEST_AUTH_HEADER });
const slugOf = async (id: string) =>
  (await db.query<{ slug: string | null }>('SELECT slug FROM themes WHERE id = ?', [id])).rows[0].slug;

beforeAll(async () => {
  gymA = await createTestGym(`Theme Slug A ${RUN}`);
  await createTestMembership(gymA, 'admin');
  gymB = await createTestGym(`Theme Slug B ${RUN}`);
  await createTestMembership(gymB, 'admin');
  for (const gym of [gymA, gymB]) {
    await db.query('UPDATE gyms SET storage_folder_prefix = ? WHERE id = ?', [`gyms/${gym}-ThemeSlug`, gym]);
  }
});

beforeEach(() => {
  Object.assign(process.env, R2_ENV);
  sendMock.mockReset();
  sendMock.mockResolvedValue({});
});

afterAll(async () => {
  await db.query('DELETE FROM themes WHERE name LIKE ?', [`${PREFIX}%`]);
  await cleanupTestGyms();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await db.end();
});

describe('Base Themes', () => {
  let firstId: string;

  it('are slugged from the name and report the slug on every read', async () => {
    const first = await request.post('/platform/themes').set(auth()).send({ name: `${PREFIX} Crème (Dark)` });
    expect(first.status).toBe(201);
    expect(first.body.slug).toBe(`${SLUG}-creme-dark`);
    firstId = first.body.id;

    const one = await request.get(`/platform/themes/${firstId}`).set(auth());
    expect(one.body.slug).toBe(`${SLUG}-creme-dark`);
    const list = await request.get('/platform/themes').set(auth());
    expect(list.body.find((t: any) => t.id === firstId).slug).toBe(`${SLUG}-creme-dark`);
  });

  it('suffix a slug the scope already holds', async () => {
    const second = await request.post('/platform/themes').set(auth()).send({ name: `${PREFIX} Creme Dark` });
    expect(second.status).toBe(201);
    expect(second.body.slug).toBe(`${SLUG}-creme-dark-2`);
  });

  it('keep the slug on rename, and ignore one named in the body', async () => {
    const put = await request.put(`/platform/themes/${firstId}`).set(auth())
      .send({ name: `${PREFIX} Renamed`, slug: 'hijacked' });
    expect(put.status).toBe(200);
    expect(put.body.name).toBe(`${PREFIX} Renamed`);
    expect(put.body.slug).toBe(`${SLUG}-creme-dark`);
    expect(await slugOf(firstId)).toBe(`${SLUG}-creme-dark`);
  });

  it('never reuse the slug of a deleted Theme', async () => {
    const doomed = await request.post('/platform/themes').set(auth()).send({ name: `${PREFIX} Gone` });
    expect(doomed.body.slug).toBe(`${SLUG}-gone`);
    expect((await request.delete(`/platform/themes/${doomed.body.id}`).set(auth())).status).toBeLessThan(300);

    const again = await request.post('/platform/themes').set(auth()).send({ name: `${PREFIX} Gone` });
    expect(again.status).toBe(201);
    expect(again.body.slug).toBe(`${SLUG}-gone-2`);
    expect(await slugOf(doomed.body.id)).toBe(`${SLUG}-gone`);
  });

  it('give a clone a slug of its own, from its own name', async () => {
    const clone = await request.post(`/platform/themes/clone/${firstId}`).set(auth()).send({ name: `${PREFIX} Clone` });
    expect(clone.status).toBe(201);
    expect(clone.body.slug).toBe(`${SLUG}-clone`);
    expect(await slugOf(firstId)).toBe(`${SLUG}-creme-dark`);
  });
});

describe('gym-owned Themes', () => {
  let sourceId: string;
  let cloneId: string;

  beforeAll(async () => {
    const source = await request.post('/platform/themes').set(auth()).send({ name: `${PREFIX} Source`, status: 'active' });
    sourceId = source.body.id;
  });

  it('are slugged per gym: the same slug in two gyms and beside the Base Theme that holds it', async () => {
    const a = await request.post(`/system/themes/clone/${sourceId}`).set(auth(gymA)).send({ name: `${PREFIX} Source` });
    expect(a.status).toBe(201);
    expect(a.body.slug).toBe(`${SLUG}-source`);
    cloneId = a.body.id;

    const b = await request.post(`/system/themes/clone/${sourceId}`).set(auth(gymB)).send({ name: `${PREFIX} Source` });
    expect(b.status).toBe(201);
    expect(b.body.slug).toBe(`${SLUG}-source`);
  });

  it('suffix within the gym and keep the slug on rename', async () => {
    const second = await request.post(`/system/themes/clone/${sourceId}`).set(auth(gymA)).send({ name: `${PREFIX} source!` });
    expect(second.status).toBe(201);
    expect(second.body.slug).toBe(`${SLUG}-source-2`);

    const put = await request.put(`/system/themes/${cloneId}`).set(auth(gymA)).send({ name: `${PREFIX} Mine`, slug: 'hijacked' });
    expect(put.status).toBe(200);
    expect(put.body.slug).toBe(`${SLUG}-source`);

    const list = await request.get('/system/themes').set(auth(gymA));
    expect(list.body.find((t: any) => t.id === cloneId).slug).toBe(`${SLUG}-source`);
  });

  it('are refused a second row with the same slug by the database', async () => {
    await expect(db.query(
      `INSERT INTO themes (id, gym_id, name, slug, status, tokens, created_at)
       VALUES (?, ?, ?, ?, 'draft', '{}', UTC_TIMESTAMP())`,
      [randomUUID(), gymA, `${PREFIX} Dup`, `${SLUG}-source`],
    )).rejects.toThrow(/Duplicate/i);
  });
});

describe('migration 535 backfill', () => {
  // The migration over this database: `raw` is the pool, and the schema steps find the column
  // and the key already there, so only the backfill of the rows left without a slug runs.
  const knex = {
    raw: async (sql: string, params: unknown[] = []) => {
      if (/^\s*ALTER/i.test(sql)) throw new Error(`unexpected DDL: ${sql}`);
      if (/information_schema/i.test(sql)) return [[{ 1: 1 }]];
      return [(await db.query(sql, params as any[])).rows];
    },
    schema: { hasColumn: async () => true },
  };

  it('fills only the rows with no slug, oldest first, suffixing a collision inside the scope', async () => {
    const ids = { baseOld: randomUUID(), baseNew: randomUUID(), gym: randomUUID(), deleted: randomUUID(), kept: randomUUID() };
    const insert = (id: string, gym: string | null, name: string, age: number, slug: string | null, deleted = false) => db.query(
      `INSERT INTO themes (id, gym_id, name, slug, status, tokens, created_at, deleted_at)
       VALUES (?, ?, ?, ?, 'draft', '{}', UTC_TIMESTAMP() - INTERVAL ? DAY, ${deleted ? 'UTC_TIMESTAMP()' : 'NULL'})`,
      [id, gym, name, slug, age],
    );
    await insert(ids.baseOld, null, `${PREFIX} Backfill`, 3, null);
    await insert(ids.baseNew, null, `${PREFIX} backfill!`, 1, null);
    await insert(ids.deleted, null, `${PREFIX} Backfill`, 2, null, true);
    await insert(ids.gym, gymA, `${PREFIX} Backfill`, 1, null);
    await insert(ids.kept, gymA, `${PREFIX} Kept`, 1, `${SLUG}-already`);

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const migration = require('../infra/migrations/535_theme_slugs.js');
    await migration.up(knex);

    expect(await slugOf(ids.baseOld)).toBe(`${SLUG}-backfill`);
    expect(await slugOf(ids.deleted)).toBe(`${SLUG}-backfill-2`);
    expect(await slugOf(ids.baseNew)).toBe(`${SLUG}-backfill-3`);
    expect(await slugOf(ids.gym)).toBe(`${SLUG}-backfill`);
    expect(await slugOf(ids.kept)).toBe(`${SLUG}-already`);

    // Safe to re-run: nothing moves.
    await migration.up(knex);
    expect(await slugOf(ids.baseNew)).toBe(`${SLUG}-backfill-3`);
  });
});
