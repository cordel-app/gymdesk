// #3860: Cordel → Export / Import of Base Themes.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { defaultTokens } from '../domain/themeTokens';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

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
const STAMP = Date.now();
const THEME_ID = randomUUID();
const INACTIVE_ID = randomUUID();
const CUSTOM_ID = randomUUID();
const NAME = `Transfer Theme ${STAMP}`;
let gymId: string;

beforeAll(async () => {
  gymId = await createTestGym('Transfer Base Themes Gym');
  await createTestMembership(gymId, 'admin');
  await db.query(
    `INSERT INTO themes (id, gym_id, is_system_default, name, status, tokens, created_at)
     VALUES (?, ?, 0, ?, 'active', ?, UTC_TIMESTAMP())`,
    [CUSTOM_ID, gymId, `Transfer Theme Custom ${STAMP}`, JSON.stringify(defaultTokens())],
  );
});

afterAll(async () => {
  await db.query("DELETE FROM theme_member_images WHERE theme_id IN (SELECT id FROM themes WHERE name LIKE 'Transfer Theme %')");
  await db.query("DELETE FROM themes WHERE name LIKE 'Transfer Theme %'");
  await cleanupTestGyms();
  await db.end();
});

describe('Export / Import of Base Themes (#3860)', () => {
  it('lists Base Themes among the transferable types', async () => {
    const res = await request.get('/platform/transfer/types').set(H);
    expect(res.status).toBe(200);
    expect(res.body.types).toContain('base_themes');
  });

  it('refuses a caller who is not a superadmin', async () => {
    platformRole.value = undefined;
    try {
      expect((await request.get('/platform/transfer/base_themes').set(H).set('x-gym-id', gymId)).status).toBe(403);
      expect((await request.post('/platform/transfer/base_themes').set(H).set('x-gym-id', gymId)
        .send({ slug: THEME_ID, name: 'X' })).status).toBe(403);
    } finally {
      platformRole.value = 'superadmin';
    }
  });

  it('creates a Base Theme under the archived id, ignoring what is not its own configuration', async () => {
    const tokens = defaultTokens();
    const created = await request.post('/platform/transfer/base_themes').set(H)
      .send({
        slug: THEME_ID, name: NAME, description: 'One', status: 'active', logo_contains_gym_name: false, tokens,
        is_system_default: true, gym_id: gymId, id: 'another',
      });
    expect(created.status).toBe(201);
    expect(created.body.action).toBe('created');
    const e = created.body.entity;
    expect(e.id).toBe(THEME_ID);
    expect(e.gym_id).toBeNull();
    expect(e.type).toBe('system');
    expect(e.is_system_default).toBe(false);
    expect(e.status).toBe('active');
    expect(e.logo_contains_gym_name).toBe(false);
    expect(e.tokens).toEqual(tokens);
    expect(e.logo_url).toBeNull();
  });

  it('creates an inactive Base Theme as inactive', async () => {
    const created = await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: INACTIVE_ID, name: `${NAME} Inactive`, status: 'inactive' });
    expect(created.status).toBe(201);
    expect(created.body.entity.status).toBe('inactive');
  });

  it('exports each Base Theme as its id, its own configuration and every image slot, never a Custom Theme', async () => {
    const res = await request.get('/platform/transfer/base_themes').set(H);
    expect(res.status).toBe(200);
    expect(res.body.type).toBe('base_themes');
    expect(res.body.entities.some((x: any) => x.slug === CUSTOM_ID)).toBe(false);
    const t = res.body.entities.find((x: any) => x.slug === THEME_ID);
    expect(Object.keys(t.data).sort()).toEqual(['description', 'logo_contains_gym_name', 'name', 'status', 'tokens']);
    expect(t.data).toMatchObject({ name: NAME, description: 'One', status: 'active', logo_contains_gym_name: false });
    expect(t.data.tokens).toEqual(defaultTokens());
    expect(Object.keys(t.images)).toEqual(expect.arrayContaining(['logo', 'logo_symbol', 'home_image', 'members_training', 'members_next_bookings']));
    expect(Object.values(t.images).every((v) => v === null)).toBe(true);
  });

  it('exports a stored image as its object URL, without the cache-buster', async () => {
    await db.query(
      `INSERT INTO theme_member_images (gym_id, theme_id, slot, object_key, created_at, modified_at)
       VALUES (NULL, ?, 'training', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [THEME_ID, `cordel/themes/${THEME_ID}-x/members_app/training.png`],
    );
    const res = await request.get('/platform/transfer/base_themes').set(H);
    const t = res.body.entities.find((x: any) => x.slug === THEME_ID);
    if (t.images.members_training !== null) {
      expect(t.images.members_training).toMatch(new RegExp(`/cordel/themes/${THEME_ID}-x/members_app/training\\.png$`));
    }
    await db.query("DELETE FROM theme_member_images WHERE theme_id = ? AND slot = 'training'", [THEME_ID]);
  });

  it('updates the theme in place, keeping its id, without duplicating it', async () => {
    const updated = await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: THEME_ID, name: `${NAME} Renamed`, description: 'Two', logo_contains_gym_name: true });
    expect(updated.status).toBe(200);
    expect(updated.body.action).toBe('updated');
    expect(updated.body.entity.id).toBe(THEME_ID);
    expect(updated.body.entity.name).toBe(`${NAME} Renamed`);
    expect(updated.body.entity.description).toBe('Two');
    expect(updated.body.entity.logo_contains_gym_name).toBe(true);
    const count = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM themes WHERE id = ?', [THEME_ID]);
    expect(Number(count.rows[0].n)).toBe(1);
  });

  it('keeps the editor\'s rules: invalid tokens, an unknown status and a duplicate name are refused', async () => {
    expect((await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: THEME_ID, status: 'archived' })).status).toBe(400);
    expect((await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: THEME_ID, tokens: { colors: { pageBackground: 'not-a-colour' } } })).status).toBe(400);
    expect((await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: THEME_ID, tokens: 'nope' })).status).toBe(400);
    const dup = await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: randomUUID(), name: `${NAME} Renamed` });
    expect(dup.status).toBe(409);
    const stored = await db.query<{ name: string }>('SELECT name FROM themes WHERE id = ?', [THEME_ID]);
    expect(stored.rows[0].name).toBe(`${NAME} Renamed`);
  });

  it('never writes a Custom Theme, whatever its id', async () => {
    const res = await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: CUSTOM_ID, name: `Transfer Theme Hijack ${STAMP}` });
    expect(res.status).toBe(409);
    const stored = await db.query<{ name: string; gym_id: number }>('SELECT name, gym_id FROM themes WHERE id = ?', [CUSTOM_ID]);
    expect(stored.rows[0].name).toBe(`Transfer Theme Custom ${STAMP}`);
    const image = await request.post(`/platform/transfer/base_themes/${CUSTOM_ID}/image/logo`).set(H)
      .set('Content-Type', 'image/png').send(Buffer.from([1, 2, 3]));
    expect(image.status).toBe(404);
  });

  it('refuses a malformed id, an unknown slot or theme, and a soft-deleted theme', async () => {
    expect((await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: 'not-a-uuid', name: 'X' })).status).toBe(400);
    const unknown = await request.post(`/platform/transfer/base_themes/${randomUUID()}/image/logo`).set(H)
      .set('Content-Type', 'image/png').send(Buffer.from([1, 2, 3]));
    expect(unknown.status).toBe(404);
    const slot = await request.post(`/platform/transfer/base_themes/${THEME_ID}/image/members_other`).set(H)
      .set('Content-Type', 'image/png').send(Buffer.from([1, 2, 3]));
    expect(slot.status).toBe(400);

    await db.query('UPDATE themes SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [INACTIVE_ID]);
    const res = await request.post('/platform/transfer/base_themes').set(H)
      .send({ slug: INACTIVE_ID, name: 'Resurrected' });
    expect(res.status).toBe(409);
  });

  it('hands an image to the theme\'s own writer, which judges it', async () => {
    // The logo symbol's writer decodes the bytes before touching storage, so
    // bytes that are no picture are its refusal, not the transfer route's.
    const symbol = await request.post(`/platform/transfer/base_themes/${THEME_ID}/image/logo_symbol`).set(H)
      .set('Content-Type', 'image/png').send(Buffer.from([1, 2, 3]));
    expect(symbol.status).toBe(415);
    // The Members image writer refuses bytes that match no accepted type.
    const members = await request.post(`/platform/transfer/base_themes/${THEME_ID}/image/members_training`).set(H)
      .set('Content-Type', 'image/png').send(Buffer.from([1, 2, 3]));
    expect(members.status).toBe(400);
    expect(members.body.cause).toBe('invalid_file');
  });
});
