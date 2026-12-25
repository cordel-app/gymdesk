// #3917 stage 2: the operator script that moves stored theme assets to their slug-based keys,
// and the rule that an upload after a rename stays in the same folder.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { planThemeAssetKeyMoves } from '../domain/themeAssetKeyMigration';
import { migrateThemeAssetKeys } from '../api/theme-asset-key-migration';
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
const NAME = `KeyMig ${RUN}`;
const SLUG = `keymig-${RUN}`;
const H = { Authorization: TEST_AUTH_HEADER };
let gymId: string;
let gymPrefix: string;

/** The commands sent for this run's own keys (the script walks every theme in the database). */
const sent = (type: 'copy' | 'delete' | 'put') => sendMock.mock.calls
  .map(([c]) => c)
  .filter((c: any) => c?.__type === type && String(c.input.Key).includes(RUN));
const keysOf = (type: 'copy' | 'delete' | 'put') => sent(type).map((c: any) => c.input.Key as string);

async function insertTheme(opts: { gym: string | null; name: string; slug: string | null; logo?: string; symbol?: string; home?: string }) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO themes (id, gym_id, name, slug, status, tokens, created_at, logo_object_key, logo_mime,
                         logo_symbol_object_key, home_image_object_key)
     VALUES (?, ?, ?, ?, 'active', '{}', UTC_TIMESTAMP(), ?, ?, ?, ?)`,
    [id, opts.gym, opts.name, opts.slug, opts.logo ?? null, opts.logo ? 'image/png' : null, opts.symbol ?? null, opts.home ?? null],
  );
  return id;
}
const themeRow = async (id: string) => (await db.query<any>(
  'SELECT logo_object_key, logo_symbol_object_key, home_image_object_key FROM themes WHERE id = ?', [id],
)).rows[0];
const slotKey = async (id: string, slot: string) => (await db.query<{ object_key: string }>(
  'SELECT object_key FROM theme_member_images WHERE theme_id = ? AND slot = ?', [id, slot],
)).rows[0]?.object_key;

beforeAll(async () => {
  gymId = await createTestGym(`Key Migration ${RUN}`);
  await createTestMembership(gymId, 'admin');
  gymPrefix = `gyms/${gymId}-KeyMig${RUN}`;
  await db.query('UPDATE gyms SET storage_folder_prefix = ? WHERE id = ?', [gymPrefix, gymId]);
});

beforeEach(() => {
  Object.assign(process.env, R2_ENV);
  sendMock.mockReset();
  sendMock.mockResolvedValue({});
});

afterAll(async () => {
  await db.query('DELETE FROM theme_member_images WHERE theme_id IN (SELECT id FROM themes WHERE name LIKE ?)', [`${NAME}%`]);
  await db.query('DELETE FROM themes WHERE name LIKE ?', [`${NAME}%`]);
  await cleanupTestGyms();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await db.end();
});

describe('planThemeAssetKeyMoves()', () => {
  const base = {
    themeId: 't1', slug: 'crimson', folderPrefix: 'cordel',
    logoObjectKey: null, logoMime: null, logoSymbolObjectKey: null, homeImageObjectKey: null, memberImages: [],
  };

  it('plans every asset whose key is not the slug-based one, and nothing else', () => {
    const moves = planThemeAssetKeyMoves({
      ...base,
      logoObjectKey: 'cordel/themes/t1-CrimsonBase/logo/logo.png', logoMime: 'image/png',
      logoSymbolObjectKey: 'cordel/themes/t1-crimson/logo/logo_symbol.webp',
      homeImageObjectKey: 'cordel/themes/t1-CrimsonBase/home/home.webp',
      memberImages: [
        { slot: 'training', object_key: 'cordel/themes/t1-CrimsonBase/members_app/training.png' },
        { slot: 'calendar', object_key: 'cordel/themes/t1-crimson/members_app/calendar.png' },
        { slot: 'not-a-slot', object_key: 'cordel/themes/t1-CrimsonBase/members_app/x.png' },
      ],
    });
    expect(moves.map((m) => [m.asset, m.slot, m.toKey])).toEqual([
      ['logo_object_key', null, 'cordel/themes/t1-crimson/logo/logo.png'],
      ['home_image_object_key', null, 'cordel/themes/t1-crimson/home/home.webp'],
      ['members_image', 'training', 'cordel/themes/t1-crimson/members_app/training.png'],
    ]);
  });

  it('moves an older layout to the same place and finds nothing once migrated', () => {
    const [legacy] = planThemeAssetKeyMoves({ ...base, folderPrefix: 'gyms/g-Acme', logoObjectKey: 'gyms/g-Acme/Branding/Logo/logo.png', logoMime: 'image/png' });
    expect(legacy.toKey).toBe('gyms/g-Acme/themes/t1-crimson/logo/logo.png');
    expect(planThemeAssetKeyMoves({ ...base, folderPrefix: 'gyms/g-Acme', logoObjectKey: legacy.toKey, logoMime: 'image/png' })).toEqual([]);
  });
});

describe('migrateThemeAssetKeys()', () => {
  it('reports what it would move on a dry run and touches nothing', async () => {
    const old = `cordel/themes/dry-${RUN}-Old/logo/logo.png`;
    const id = await insertTheme({ gym: null, name: `${NAME} Dry`, slug: `${SLUG}-dry`, logo: old });
    const lines: string[] = [];
    const report = await migrateThemeAssetKeys({ execute: false, log: (l) => lines.push(l) });

    expect(lines).toContain(`would move ${old} -> cordel/themes/${id}-${SLUG}-dry/logo/logo.png`);
    expect(report.moved).toBe(0);
    expect(sent('copy')).toHaveLength(0);
    expect((await themeRow(id)).logo_object_key).toBe(old);
    await db.query('DELETE FROM themes WHERE id = ?', [id]);
  });

  it('copies, re-points and only then deletes, for every asset of a Base and a gym Theme', async () => {
    const baseOld = `cordel/themes/b-${RUN}-OldName`;
    const baseId = await insertTheme({
      gym: null, name: `${NAME} Base`, slug: `${SLUG}-base`,
      logo: `${baseOld}/logo/logo.png`, symbol: `${baseOld}/logo/logo_symbol.webp`, home: `${baseOld}/home/home.webp`,
    });
    await db.query(
      `INSERT INTO theme_member_images (gym_id, theme_id, slot, object_key, created_at, modified_at)
       VALUES (NULL, ?, 'training', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [baseId, `${baseOld}/members_app/training.png`],
    );
    const gymOld = `${gymPrefix}/themes/g-${RUN}-OldName`;
    const gymThemeId = await insertTheme({ gym: gymId, name: `${NAME} Gym`, slug: `${SLUG}-gym`, logo: `${gymOld}/logo/logo.png` });

    // Each delete must come after the row already points at the copy.
    const rowsAtDelete: string[] = [];
    sendMock.mockImplementation(async (command: any) => {
      if (command?.__type === 'delete' && command.input.Key === `${baseOld}/logo/logo.png`) {
        rowsAtDelete.push((await themeRow(baseId)).logo_object_key);
      }
      return {};
    });

    const report = await migrateThemeAssetKeys({ execute: true });
    expect(report.failed).toEqual([]);

    const baseNew = `cordel/themes/${baseId}-${SLUG}-base`;
    expect(await themeRow(baseId)).toEqual({
      logo_object_key: `${baseNew}/logo/logo.png`,
      logo_symbol_object_key: `${baseNew}/logo/logo_symbol.webp`,
      home_image_object_key: `${baseNew}/home/home.webp`,
    });
    expect(await slotKey(baseId, 'training')).toBe(`${baseNew}/members_app/training.png`);
    expect((await themeRow(gymThemeId)).logo_object_key).toBe(`${gymPrefix}/themes/${gymThemeId}-${SLUG}-gym/logo/logo.png`);

    expect(keysOf('copy')).toEqual(expect.arrayContaining([
      `${baseNew}/logo/logo.png`, `${baseNew}/logo/logo_symbol.webp`, `${baseNew}/home/home.webp`,
      `${baseNew}/members_app/training.png`, `${gymPrefix}/themes/${gymThemeId}-${SLUG}-gym/logo/logo.png`,
    ]));
    expect(keysOf('delete')).toEqual(expect.arrayContaining([
      `${baseOld}/logo/logo.png`, `${baseOld}/logo/logo_symbol.webp`, `${baseOld}/home/home.webp`,
      `${baseOld}/members_app/training.png`, `${gymOld}/logo/logo.png`,
    ]));
    expect(rowsAtDelete).toEqual([`${baseNew}/logo/logo.png`]);

    // A second run finds nothing to do for these themes.
    sendMock.mockClear();
    await migrateThemeAssetKeys({ execute: true });
    expect(sent('copy')).toHaveLength(0);
    expect(sent('delete')).toHaveLength(0);
  });

  it('keeps the row and the old object when the copy fails, and finishes on a retry', async () => {
    const old = `cordel/themes/f-${RUN}-OldName/logo/logo.png`;
    const id = await insertTheme({ gym: null, name: `${NAME} Fail`, slug: `${SLUG}-fail`, logo: old });
    const target = `cordel/themes/${id}-${SLUG}-fail/logo/logo.png`;

    sendMock.mockImplementation(async (command: any) => {
      if (command?.__type === 'copy' && command.input.Key === target) throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
      return {};
    });
    const failed = await migrateThemeAssetKeys({ execute: true });
    expect(failed.failed.map((f) => [f.step, f.move.fromKey])).toContainEqual(['copy', old]);
    expect((await themeRow(id)).logo_object_key).toBe(old);
    expect(keysOf('delete')).not.toContain(old);

    sendMock.mockReset();
    sendMock.mockResolvedValue({});
    const retried = await migrateThemeAssetKeys({ execute: true });
    expect(retried.failed).toEqual([]);
    expect((await themeRow(id)).logo_object_key).toBe(target);
    expect(keysOf('delete')).toContain(old);
  });

  it('leaves a theme with no slug, and an old object another row still references', async () => {
    const shared = `cordel/themes/s-${RUN}-Shared/logo/logo.png`;
    const noSlug = await insertTheme({ gym: null, name: `${NAME} NoSlug`, slug: null, logo: shared });
    const withSlug = await insertTheme({ gym: null, name: `${NAME} Shares`, slug: `${SLUG}-shares`, logo: shared });

    const report = await migrateThemeAssetKeys({ execute: true });
    expect((await themeRow(noSlug)).logo_object_key).toBe(shared);
    expect((await themeRow(withSlug)).logo_object_key).toBe(`cordel/themes/${withSlug}-${SLUG}-shares/logo/logo.png`);
    expect(keysOf('delete')).not.toContain(shared);
    expect(report.leftover.map((l) => l.key)).toContain(shared);
  });
});

describe('a renamed Theme keeps its asset folder', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');

  it('uploads the logo to the same slug-based key before and after the rename', async () => {
    const created = await request.post('/platform/themes').set(H).send({ name: `${NAME} Rename` });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const key = `cordel/themes/${id}-${SLUG}-rename/logo/logo.png`;

    const upload = () => request.post(`/platform/themes/${id}/logo`).set(H).set('Content-Type', 'image/png').send(PNG);
    expect((await upload()).status).toBe(200);
    expect((await themeRow(id)).logo_object_key).toBe(key);

    expect((await request.put(`/platform/themes/${id}`).set(H).send({ name: `${NAME} Renamed Twice` })).status).toBe(200);
    sendMock.mockClear();
    expect((await upload()).status).toBe(200);
    expect((await themeRow(id)).logo_object_key).toBe(key);
    // Same key, so nothing was left behind to sweep.
    expect(sent('delete')).toHaveLength(0);
  });
});
