// #3860, #3917: Cordel → Export / Import of Base Themes, matched by slug.

import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { defaultTokens } from '../domain/themeTokens';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const sendMock = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn().mockImplementation(function () { return { send: sendMock }; }),
  PutObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'put', input }; }),
  GetObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'get', input }; }),
  DeleteObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'delete', input }; }),
  CopyObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'copy', input }; }),
}));

const platformRole = vi.hoisted(() => ({ value: 'superadmin' as string | undefined }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: platformRole.value ? { platform_role: platformRole.value } : {},
          fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: { createInvitation: vi.fn().mockResolvedValue({ id: 'inv' }), revokeInvitation: vi.fn().mockResolvedValue({}) },
      emailAddresses: { getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 't@example.com' }) },
    })),
  };
});

const H = { Authorization: TEST_AUTH_HEADER };
const RUN = Math.random().toString(36).slice(2, 8);
const NAME = `Transfer Theme ${RUN}`;
const SLUG = `transfer-theme-${RUN}`;
/** The id the theme has in the database the archive came from; never this database's. */
const SOURCE_ID = randomUUID();
const CUSTOM_ID = randomUUID();
let gymId: string;
let themeId: string;

const R2_ENV = {
  CLOUDFLARE_R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'test-key-id',
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'test-secret',
  CLOUDFLARE_R2_BUCKET: 'test-bucket',
} as const;
const originalEnv = Object.fromEntries(Object.keys(R2_ENV).map((k) => [k, process.env[k]]));

const sent = (type: 'put' | 'delete') => sendMock.mock.calls.map(([c]) => c).filter((c: any) => c?.__type === type);
/** Real objects only: a folder marker is a zero-byte key ending in `/`. */
const putObjects = () => sent('put').filter((c: any) => !String(c.input.Key).endsWith('/'));
const picture = (colour: string) => sharp({ create: { width: 16, height: 16, channels: 4, background: colour } }).png().toBuffer();
const post = (body: Record<string, unknown>) => request.post('/platform/transfer/base_themes').set(H).send(body);
const upload = (slug: string, slot: string, bytes: Buffer) => request
  .post(`/platform/transfer/base_themes/${slug}/image/${slot}`).set(H).set('Content-Type', 'image/png').send(bytes);
const remove = (slug: string, slot: string) => request.delete(`/platform/transfer/base_themes/${slug}/image/${slot}`).set(H);
const row = async (id: string) => (await db.query<any>(
  'SELECT id, gym_id, name, slug, logo_object_key, logo_symbol_object_key, home_image_object_key FROM themes WHERE id = ?', [id],
)).rows[0];
const slotKey = async (id: string, slot: string) => (await db.query<{ object_key: string }>(
  'SELECT object_key FROM theme_member_images WHERE theme_id = ? AND slot = ?', [id, slot],
)).rows[0]?.object_key ?? null;

beforeAll(async () => {
  gymId = await createTestGym('Transfer Base Themes Gym');
  await createTestMembership(gymId, 'admin');
  // A gym's Custom Theme holding the very slug the archive names: another scope.
  await db.query(
    `INSERT INTO themes (id, gym_id, is_system_default, name, slug, status, tokens, created_at)
     VALUES (?, ?, 0, ?, ?, 'active', ?, UTC_TIMESTAMP())`,
    [CUSTOM_ID, gymId, `${NAME} Custom`, SLUG, JSON.stringify(defaultTokens())],
  );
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

describe('Export / Import of Base Themes (#3860, #3917)', () => {
  it('lists Base Themes among the transferable types', async () => {
    const res = await request.get('/platform/transfer/types').set(H);
    expect(res.status).toBe(200);
    expect(res.body.types).toContain('base_themes');
  });

  it('refuses a caller who is not a superadmin', async () => {
    platformRole.value = undefined;
    try {
      expect((await request.get('/platform/transfer/base_themes').set(H).set('x-gym-id', gymId)).status).toBe(403);
      expect((await post({ slug: SLUG, name: 'X' }).set('x-gym-id', gymId)).status).toBe(403);
      expect((await remove(SLUG, 'logo').set('x-gym-id', gymId)).status).toBe(403);
    } finally {
      platformRole.value = 'superadmin';
    }
  });

  it('creates a Base Theme with the archive\'s slug under an id of this database\'s own', async () => {
    const tokens = defaultTokens();
    const created = await post({
      slug: SLUG, name: NAME, description: 'One', status: 'active', logo_contains_gym_name: false, tokens,
      is_system_default: true, gym_id: gymId, id: SOURCE_ID,
    });
    expect(created.status).toBe(201);
    expect(created.body.action).toBe('created');
    const e = created.body.entity;
    themeId = e.id;
    expect(e.slug).toBe(SLUG);
    expect(e.id).not.toBe(SOURCE_ID);
    expect(e.gym_id).toBeNull();
    expect(e.type).toBe('system');
    expect(e.is_system_default).toBe(false);
    expect(e.status).toBe('active');
    expect(e.logo_contains_gym_name).toBe(false);
    expect(e.tokens).toEqual(tokens);
    // The gym's Custom Theme with the same slug is another scope: no collision, and untouched.
    expect((await row(CUSTOM_ID)).name).toBe(`${NAME} Custom`);
  });

  it('creates an inactive Base Theme as inactive', async () => {
    const created = await post({ slug: `${SLUG}-inactive`, name: `${NAME} Inactive`, status: 'inactive' });
    expect(created.status).toBe(201);
    expect(created.body.entity.status).toBe('inactive');
    expect(created.body.entity.slug).toBe(`${SLUG}-inactive`);
  });

  it('exports each Base Theme under its slug with no database id anywhere, never a Custom Theme', async () => {
    const res = await request.get('/platform/transfer/base_themes').set(H);
    expect(res.status).toBe(200);
    expect(res.body.type).toBe('base_themes');
    const mine = res.body.entities.filter((x: any) => x.slug === SLUG);
    // One entity for the slug: the Base Theme, not the gym's Custom Theme that shares it.
    expect(mine).toHaveLength(1);
    const t = mine[0];
    expect(t.data.name).toBe(NAME);
    expect(Object.keys(t).sort()).toEqual(['data', 'images', 'slug']);
    expect(Object.keys(t.data).sort()).toEqual(['description', 'logo_contains_gym_name', 'name', 'status', 'tokens']);
    expect(Object.keys(t.images)).toEqual(expect.arrayContaining(['logo', 'logo_symbol', 'home_image', 'members_training', 'members_next_bookings']));
    expect(Object.values(t.images).every((v) => v === null)).toBe(true);
    expect(JSON.stringify(t)).not.toContain(themeId);
    expect(res.body.entities.every((x: any) => !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(x.slug))).toBe(true);
  });

  it('updates the theme holding the slug in place, keeping this database\'s id and the slug', async () => {
    const updated = await post({ slug: SLUG, name: `${NAME} Renamed`, description: 'Two', logo_contains_gym_name: true });
    expect(updated.status).toBe(200);
    expect(updated.body.action).toBe('updated');
    expect(updated.body.entity.id).toBe(themeId);
    expect(updated.body.entity.slug).toBe(SLUG);
    expect(updated.body.entity.name).toBe(`${NAME} Renamed`);
    expect(updated.body.entity.description).toBe('Two');
    const count = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM themes WHERE gym_id IS NULL AND slug = ?', [SLUG]);
    expect(Number(count.rows[0].n)).toBe(1);
    expect((await row(CUSTOM_ID)).name).toBe(`${NAME} Custom`);
  });

  it('never matches by id: an archive naming a theme by its UUID is refused and writes nothing', async () => {
    const byOwnId = await post({ slug: themeId, name: `${NAME} Hijack` });
    expect(byOwnId.status).toBe(400);
    expect(byOwnId.body.error).toMatch(/database id/);
    const byCustomId = await post({ slug: CUSTOM_ID, name: `${NAME} Hijack` });
    expect(byCustomId.status).toBe(400);
    expect((await row(themeId)).name).toBe(`${NAME} Renamed`);
    expect((await row(CUSTOM_ID)).name).toBe(`${NAME} Custom`);
    expect((await upload(themeId, 'logo', await picture('#f00'))).status).toBe(404);
  });

  it('keeps the editor\'s rules: invalid tokens, an unknown status and a duplicate name are refused', async () => {
    expect((await post({ slug: SLUG, status: 'archived' })).status).toBe(400);
    expect((await post({ slug: SLUG, tokens: { colors: { pageBackground: 'not-a-colour' } } })).status).toBe(400);
    expect((await post({ slug: SLUG, tokens: 'nope' })).status).toBe(400);
    expect((await post({ slug: `${SLUG}-dup`, name: `${NAME} Renamed` })).status).toBe(409);
    expect((await row(themeId)).name).toBe(`${NAME} Renamed`);
  });

  it('refuses a malformed slug, an unknown slot or theme, and a soft-deleted theme', async () => {
    expect((await post({ slug: 'Not A Slug', name: 'X' })).status).toBe(400);
    expect((await upload(`${SLUG}-nobody`, 'logo', await picture('#f00'))).status).toBe(404);
    expect((await upload(SLUG, 'members_other', await picture('#f00'))).status).toBe(400);
    expect((await remove(SLUG, 'members_other')).status).toBe(400);
    expect((await remove(`${SLUG}-nobody`, 'logo')).status).toBe(404);

    await db.query('UPDATE themes SET deleted_at = UTC_TIMESTAMP() WHERE gym_id IS NULL AND slug = ?', [`${SLUG}-inactive`]);
    expect((await post({ slug: `${SLUG}-inactive`, name: 'Resurrected' })).status).toBe(409);
    expect((await upload(`${SLUG}-inactive`, 'logo', await picture('#f00'))).status).toBe(404);
  });

  it('hands an image to the theme\'s own writer, which judges it', async () => {
    expect((await upload(SLUG, 'logo_symbol', Buffer.from([1, 2, 3]))).status).toBe(415);
    const members = await upload(SLUG, 'members_training', Buffer.from([1, 2, 3]));
    expect(members.status).toBe(400);
    expect(members.body.cause).toBe('invalid_file');
  });

  describe('images', () => {
    const folder = () => `cordel/themes/${themeId}-${SLUG}`;
    const slots = () => [
      { slot: 'logo', key: `${folder()}/logo/logo.png`, stored: async () => (await row(themeId)).logo_object_key },
      { slot: 'logo_symbol', key: `${folder()}/logo/logo_symbol.webp`, stored: async () => (await row(themeId)).logo_symbol_object_key },
      { slot: 'home_image', key: `${folder()}/home/home.webp`, stored: async () => (await row(themeId)).home_image_object_key },
      { slot: 'members_training', key: `${folder()}/members_app/training.png`, stored: () => slotKey(themeId, 'training') },
      { slot: 'members_next_bookings', key: `${folder()}/members_app/next_bookings.png`, stored: () => slotKey(themeId, 'next_bookings') },
    ];

    it('stores every slot under the destination theme\'s own slug-based key, and a second import replaces it there', async () => {
      for (const { slot, key, stored } of slots()) {
        sendMock.mockClear();
        expect((await upload(SLUG, slot, await picture('#ff0000'))).status, slot).toBe(200);
        expect(await stored(), slot).toBe(key);
        const first = putObjects().find((c: any) => c.input.Key === key);
        expect(first, slot).toBeDefined();

        sendMock.mockClear();
        expect((await upload(SLUG, slot, await picture('#0000ff'))).status, slot).toBe(200);
        expect(await stored(), slot).toBe(key);
        const second = putObjects().find((c: any) => c.input.Key === key);
        expect(second, slot).toBeDefined();
        // Changed bytes, same key: the destination asset is updated, not duplicated.
        expect(Buffer.compare(first.input.Body, second.input.Body), slot).not.toBe(0);
        expect(putObjects().every((c: any) => String(c.input.Key).startsWith(`${folder()}/`)), slot).toBe(true);
      }
      // Nothing of the import reached the gym's Custom Theme that shares the slug.
      const custom = await row(CUSTOM_ID);
      expect(custom.logo_object_key).toBeNull();
      expect(await slotKey(CUSTOM_ID, 'training')).toBeNull();
    });

    it('exports the stored images and leaves a blob-only logo out, so an import cannot remove it', async () => {
      const res = await request.get('/platform/transfer/base_themes').set(H);
      const t = res.body.entities.find((x: any) => x.slug === SLUG);
      if (t.images.logo !== null) expect(t.images.logo).toMatch(/\/logo\/logo\.png$/);

      const blobId = randomUUID();
      await db.query(
        `INSERT INTO themes (id, gym_id, is_system_default, name, slug, status, tokens, created_at, logo_mime, logo_bytes)
         VALUES (?, NULL, 0, ?, ?, 'active', '{}', UTC_TIMESTAMP(), 'image/png', ?)`,
        [blobId, `${NAME} Blob`, `${SLUG}-blob`, Buffer.from([1, 2, 3])],
      );
      const again = await request.get('/platform/transfer/base_themes').set(H);
      const blob = again.body.entities.find((x: any) => x.slug === `${SLUG}-blob`);
      expect('logo' in blob.images).toBe(false);
      expect(blob.images.logo_symbol).toBeNull();
    });

    it('removes a slot the archive lists as empty: object first, then the reference', async () => {
      for (const { slot, key, stored } of slots()) {
        sendMock.mockClear();
        const res = await remove(SLUG, slot);
        expect(res.status, slot).toBe(200);
        expect(await stored(), slot).toBeNull();
        // A Members App slot is cleared by its row alone (#725); the others delete their object.
        if (!slot.startsWith('members_')) expect(sent('delete').map((c: any) => c.input.Key), slot).toContain(key);
      }
      // Already empty: still a success, nothing to delete.
      sendMock.mockClear();
      expect((await remove(SLUG, 'logo')).status).toBe(200);
      expect(sent('delete')).toHaveLength(0);
    });

    it('keeps the reference when the object cannot be deleted', async () => {
      expect((await upload(SLUG, 'home_image', await picture('#00ff00'))).status).toBe(200);
      sendMock.mockImplementation(async (command: any) => {
        if (command?.__type === 'delete') throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
        return {};
      });
      expect((await remove(SLUG, 'home_image')).status).toBe(502);
      expect((await row(themeId)).home_image_object_key).toBe(`${folder()}/home/home.webp`);
    });
  });
});
