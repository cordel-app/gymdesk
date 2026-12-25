// #715 — images for the **Base Nutrition Library**: the superadmin upload route
// (`POST /platform/nutrition-library/:id/image`), the `image_url` the API
// exposes, and the one-time backfill script that populates the existing foods.
//
// Separate from platform-nutrition-library.test.ts for the same reason
// base-theme-members-images.test.ts is separate from themes.test.ts: this file
// mocks @aws-sdk/client-s3 and moves the CLOUDFLARE_R2_* env around.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestBaseFood, createTestGym, createTestMembership, deleteTestBaseFoods, request } from './helpers';
import sharp from 'sharp';
import { encodePngRgba } from '../domain/pngImage';
const BASE_NUTRITION_IMAGE_SIZE = 512;
import { backfillBaseNutritionImages, parseArgs } from '../scripts/backfill-base-nutrition-images';

const sendMock = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn().mockImplementation(function () { return { send: sendMock }; }),
  PutObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'put', input }; }),
  GetObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'get', input }; }),
  DeleteObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'delete', input }; }),
  CopyObjectCommand: vi.fn().mockImplementation(function (input) { return { __type: 'copy', input }; }),
}));

const R2_ENV_KEYS = [
  'CLOUDFLARE_R2_ENDPOINT',
  'CLOUDFLARE_R2_ACCESS_KEY_ID',
  'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_R2_BUCKET',
] as const;

const R2_ENDPOINT = 'https://example.r2.cloudflarestorage.com';
const R2_BUCKET = 'test-bucket';

const originalEnv: Record<string, string | undefined> = {};
for (const key of R2_ENV_KEYS) originalEnv[key] = process.env[key];

function setStorageConfigured() {
  process.env.CLOUDFLARE_R2_ENDPOINT = R2_ENDPOINT;
  process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = 'test-key-id';
  process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = 'test-secret';
  process.env.CLOUDFLARE_R2_BUCKET = R2_BUCKET;
}

/** A valid upload: 512×512, PNG, alpha channel. */
function validPng(size = BASE_NUTRITION_IMAGE_SIZE): Buffer {
  return encodePngRgba(size, size, Buffer.alloc(size * size * 4, 0x40));
}

/** Any decodable picture is accepted since #1562 — a non-square, opaque JPEG included. */
async function jpegOf(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } }).jpeg().toBuffer();
}

const NOT_AN_IMAGE = Buffer.from('<html>definitely not a picture</html>');

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockAsSuperadmin() {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(superadminUser as any);
}

function mockAsNonSuperadmin() {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(regularUser as any);
}

function sentCommands(type: 'put' | 'delete') {
  return sendMock.mock.calls.map(([command]) => command).filter((c: any) => c?.__type === type);
}

const BASE_FOOD_NAME = 'Test Base Image Chicken Breast';
const SECOND_FOOD_NAME = 'Test Base Image Salmon, Atlantic';
const GYM_FOOD_NAME = 'Test Base Image Gym Owned Food';

let gymId: string;
let foodId: number;
let secondFoodId: number;
let foodSlug: string;
let gymFoodId: number;

async function createBaseFood(name: string): Promise<number> {
  // #1849 F2: Cordel's router owns the Base row; the legacy System row is its mirror.
  return createTestBaseFood(name);
}

function upload(id: number | string, body: Buffer, contentType = 'image/png') {
  return request
    .post(`/platform/nutrition-library/${id}/image`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('Content-Type', contentType)
    .send(body);
}

async function imageUrlOf(id: number): Promise<string | null> {
  // A System food's image lives on its Base row (the legacy row mirrors it); a gym food's on its own.
  const { rows } = await db.query<{ image_url: string | null }>(
    `SELECT image_url FROM base_nutrition_library_items WHERE id = ?
     UNION ALL SELECT image_url FROM nutrition_library_items WHERE id = ? AND gym_id IS NOT NULL`,
    [id, id],
  );
  return rows[0]?.image_url ?? null;
}

beforeAll(async () => {
  gymId = await createTestGym('BaseNutritionImagesGym');
  await createTestMembership(gymId, 'admin');

  foodId = await createBaseFood(BASE_FOOD_NAME);
  // The key is built from the persisted slug (#3350), deliberately not what the
  // name sanitizes to. The second food keeps no slug: the name fallback.
  foodSlug = `base-image-chicken-${foodId}`;
  await db.query('UPDATE base_nutrition_library_items SET slug = ? WHERE id = ?', [foodSlug, foodId]);
  secondFoodId = await createBaseFood(SECOND_FOOD_NAME);
  const { insertId } = await db.query(
    "INSERT INTO nutrition_library_items (gym_id, name, status) VALUES (?, ?, 'active')",
    [gymId, GYM_FOOD_NAME],
  );
  gymFoodId = insertId as number;
});

afterAll(async () => {
  await deleteTestBaseFoods("name LIKE 'Test Base Image %'");
  await cleanupTestGyms();
  for (const key of R2_ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  await db.end();
});

beforeEach(async () => {
  setStorageConfigured();
  mockAsSuperadmin();
  sendMock.mockReset();
  sendMock.mockResolvedValue({});
  await db.query(
    "UPDATE base_nutrition_library_items SET image_url = NULL, name = ?, deleted_at = NULL WHERE id = ?",
    [BASE_FOOD_NAME, foodId],
  );
  await db.query('UPDATE base_nutrition_library_items SET image_url = NULL, deleted_at = NULL WHERE id = ?', [secondFoodId]);
  await db.query("UPDATE nutrition_library_items SET image_url = NULL, status = 'active' WHERE id = ?", [gymFoodId]);
});

afterEach(() => {
  for (const key of R2_ENV_KEYS) delete process.env[key];
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

describe('POST /platform/nutrition-library/:id/image — auth', () => {
  it('returns 401 without auth', async () => {
    const res = await request
      .post(`/platform/nutrition-library/${foodId}/image`)
      .set('Content-Type', 'image/png')
      .send(validPng());
    expect(res.status).toBe(401);
    expect(sentCommands('put')).toHaveLength(0);
  });

  it('returns 403 for an authenticated non-superadmin', async () => {
    mockAsNonSuperadmin();
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(403);
    expect(sentCommands('put')).toHaveLength(0);
  });
});

// ─── Happy path ───────────────────────────────────────────────────────────────

/**
 * `cordel/nutrition/<food_id>-<slug>.webp`, matched whole (#3350). #1035 §12 keys the
 * object by the **food** rather than by a per-upload UUID, so the pattern takes
 * the row's id: a replacement lands on this very key again, which is what the
 * two sweep cases below assert.
 */
const keyPattern = (id: number, name: string) =>
  new RegExp(`^cordel/nutrition/${id}-${name}\\.webp$`);
/** The same key as a suffix, for the URL a read reports. */
const urlPattern = (id: number, name: string) =>
  new RegExp(`/cordel/nutrition/${id}-${name}\\.webp$`);
const objectPuts = () => sentCommands('put').filter((c: any) => !c.input.Key.endsWith('/'));
/** The master's key — the thumbnail is the other object of the pair. */
const lastPutKey = () => {
  const masters = objectPuts().filter((c: any) => !c.input.Key.endsWith('-thumbnail.webp'));
  return masters[masters.length - 1]?.input.Key as string;
};
const thumbOf = (key: string) => key.replace(/\.webp$/, '-thumbnail.webp');

describe('POST /platform/nutrition-library/:id/image', () => {
  it('stores the 1080 master and the 256 thumbnail as WebP and persists the master URL', async () => {
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);

    const key = lastPutKey();
    expect(key).toMatch(keyPattern(foodId, foodSlug));
    const puts = objectPuts();
    expect(puts.map((c: any) => c.input.Key)).toEqual([key, thumbOf(key)]);
    for (const put of puts) expect(put.input).toMatchObject({ Bucket: R2_BUCKET, ContentType: 'image/webp' });
    const master = await sharp(puts[0].input.Body).metadata();
    const thumb = await sharp(puts[1].input.Body).metadata();
    expect([master.format, master.width, master.height]).toEqual(['webp', 1080, 1080]);
    expect([thumb.format, thumb.width, thumb.height]).toEqual(['webp', 256, 256]);
    expect(key.startsWith('cordel/')).toBe(true);
    expect(key).not.toContain('gyms/');

    const expectedUrl = `${R2_ENDPOINT}/${R2_BUCKET}/${key}`;
    expect(res.body.image_url).toBe(expectedUrl);
    expect(await imageUrlOf(foodId)).toBe(expectedUrl);
  });

  it('falls back to the sanitized food name for a food with no slug', async () => {
    const res = await upload(secondFoodId, validPng());
    expect(res.status).toBe(200);
    expect(lastPutKey()).toMatch(keyPattern(secondFoodId, 'Test-Base-Image-Salmon-Atlantic'));
  });

  it('writes the cordel/nutrition/ folder markers', async () => {
    await upload(foodId, validPng());
    const keys = sentCommands('put').map((c: any) => c.input.Key);
    expect(keys).toContain('cordel/');
    expect(keys).toContain('cordel/nutrition/');
  });

  it('overwrites the food\'s own key on replacement and sweeps nothing', async () => {
    // #1035 keys the object by the food, so a replacement rewrites the very key
    // the row already points at. There is no predecessor object to delete, and a
    // sweep here would remove the image that was just uploaded. The key moves
    // only when the food is renamed or its stored key predates #1035, which the
    // next two cases cover.
    await upload(foodId, validPng());
    const firstKey = lastPutKey();
    sendMock.mockClear();

    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);
    const secondKey = lastPutKey();
    expect(secondKey).toMatch(keyPattern(foodId, foodSlug));
    expect(secondKey).toBe(firstKey);
    expect(await imageUrlOf(foodId)).toBe(`${R2_ENDPOINT}/${R2_BUCKET}/${secondKey}`);
    expect(sentCommands('delete')).toHaveLength(0);
  });

  it('keeps the slug key on a rename and sweeps nothing (#3350)', async () => {
    await upload(foodId, validPng());
    const firstKey = lastPutKey();

    await db.query('UPDATE base_nutrition_library_items SET name = ? WHERE id = ?', ['Test Base Image Renamed Food', foodId]);
    sendMock.mockClear();

    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);
    expect(lastPutKey()).toBe(firstKey);
    expect(firstKey).not.toContain('Renamed');
    expect(sentCommands('delete')).toHaveLength(0);
  });

  it('moves an image stored under a pre-#3350 name key to the slug key and deletes the old pair', async () => {
    const staleKey = `cordel/nutrition/${foodId}-Test-Base-Image-Chicken-Breast.webp`;
    await db.query('UPDATE base_nutrition_library_items SET image_url = ? WHERE id = ?', [`${R2_ENDPOINT}/${R2_BUCKET}/${staleKey}`, foodId]);

    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);
    const newKey = lastPutKey();
    expect(newKey).toMatch(keyPattern(foodId, foodSlug));
    expect(sentCommands('delete').map((c: any) => c.input.Key).sort()).toEqual([staleKey, thumbOf(staleKey)].sort());
    expect(await imageUrlOf(foodId)).toBe(`${R2_ENDPOINT}/${R2_BUCKET}/${newKey}`);
  });

  it('moves an image stored under the old cordel/Nutrition/ folder', async () => {
    const legacyKey = `cordel/Nutrition/${foodId}-Test-Base-Image-Chicken-Breast.png`; // pre-#1035, pre-#1562
    await db.query('UPDATE base_nutrition_library_items SET image_url = ? WHERE id = ?', [`${R2_ENDPOINT}/${R2_BUCKET}/${legacyKey}`, foodId]);

    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);
    expect(lastPutKey()).toMatch(keyPattern(foodId, foodSlug));
    expect(sentCommands('delete').map((c: any) => c.input.Key)).toEqual([legacyKey]);
  });

  it('still saves the new image when sweeping the old name-keyed object fails', async () => {
    const staleKey = `cordel/nutrition/${foodId}-Test-Base-Image-Chicken-Breast.webp`;
    await db.query('UPDATE base_nutrition_library_items SET image_url = ? WHERE id = ?', [`${R2_ENDPOINT}/${R2_BUCKET}/${staleKey}`, foodId]);
    sendMock.mockReset();
    sendMock.mockImplementation((command: any) => (
      command?.__type === 'delete' ? Promise.reject(new Error('R2 down')) : Promise.resolve({})
    ));

    const res = await upload(foodId, validPng());
    expect(res.status).toBe(200);
    expect(await imageUrlOf(foodId)).toContain(`${foodSlug}.webp`);
  });
});

// ─── Validation ───────────────────────────────────────────────────────────────

describe('POST /platform/nutrition-library/:id/image — validation', () => {
  it('rejects a non-image content type with 415', async () => {
    const res = await upload(foodId, Buffer.from('{}'), 'application/json');
    expect(res.status).toBe(415);
    expect(sentCommands('put')).toHaveLength(0);
  });

  it('judges the bytes, not the Content-Type header', async () => {
    const res = await upload(foodId, validPng(), 'image/jpeg');
    expect(res.status).toBe(200);
  });

  it('rejects bytes that are not a picture', async () => {
    const res = await upload(foodId, NOT_AN_IMAGE);
    expect(res.status).toBe(400);
    expect(['unreadable', 'unsupported_format']).toContain(res.body.reason);
    expect(sentCommands('put')).toHaveLength(0);
  });

  it('accepts a non-square, opaque JPEG and contains it in the 1080 square without stretching', async () => {
    const res = await upload(foodId, await jpegOf(600, 300), 'image/jpeg');
    expect(res.status).toBe(200);
    const [master, thumb] = objectPuts().map((c: any) => c.input.Body);
    expect((await sharp(master).metadata()).width).toBe(1080);
    expect((await sharp(master).metadata()).height).toBe(1080);
    expect((await sharp(thumb).metadata()).width).toBe(256);
    // contained, so the corner is padding (transparent), not stretched picture
    const { data } = await sharp(master).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
  });

  it('leaves the existing image in place when an upload is refused', async () => {
    await upload(foodId, validPng());
    const good = await imageUrlOf(foodId);
    sendMock.mockClear();

    const res = await upload(foodId, NOT_AN_IMAGE);
    expect(res.status).toBe(400);
    expect(await imageUrlOf(foodId)).toBe(good);
    expect(sentCommands('put')).toHaveLength(0);
    expect(sentCommands('delete')).toHaveLength(0);
  });

  it('does not persist a URL when the upload to R2 fails', async () => {
    sendMock.mockReset();
    sendMock.mockRejectedValue(new Error('R2 is unreachable'));
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(502);
    expect(await imageUrlOf(foodId)).toBeNull();
  });

  it('does not persist a URL and removes the new master when the thumbnail upload fails', async () => {
    sendMock.mockReset();
    sendMock.mockImplementation((command: any) => (
      command?.__type === 'put' && String(command.input.Key).endsWith('-thumbnail.webp')
        ? Promise.reject(new Error('R2 rejected the thumbnail'))
        : Promise.resolve({})
    ));
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(502);
    expect(await imageUrlOf(foodId)).toBeNull();
    expect(sentCommands('delete').map((c: any) => c.input.Key)).toEqual([lastPutKey()]);
  });

  it('keeps the previous image reference when a replacement fails', async () => {
    await upload(foodId, validPng());
    const good = await imageUrlOf(foodId);
    sendMock.mockReset();
    sendMock.mockRejectedValue(new Error('R2 is unreachable'));
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(502);
    expect(await imageUrlOf(foodId)).toBe(good);
  });

  it('returns 503 when the deployment has no R2 configured', async () => {
    for (const key of R2_ENV_KEYS) delete process.env[key];
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(503);
    expect(res.body.missingConfig).toContain('CLOUDFLARE_R2_BUCKET');
    expect(sentCommands('put')).toHaveLength(0);
  });
});

// ─── Scope: base foods only ──────────────────────────────────────────────────

describe('POST /platform/nutrition-library/:id/image — scope', () => {
  it('returns 404 for a gym-owned food, so no gym item is reachable here', async () => {
    const res = await upload(gymFoodId, validPng());
    expect(res.status).toBe(404);
    expect(sentCommands('put')).toHaveLength(0);
    expect(await imageUrlOf(gymFoodId)).toBeNull();
  });

  it('returns 404 for an unknown food', async () => {
    const res = await upload(99999999, validPng());
    expect(res.status).toBe(404);
  });

  it('returns 409 for a deleted food', async () => {
    await db.query('UPDATE base_nutrition_library_items SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [foodId]);
    const res = await upload(foodId, validPng());
    expect(res.status).toBe(409);
    expect(sentCommands('put')).toHaveLength(0);
  });
});

// ─── The API exposes the reference ───────────────────────────────────────────

describe('GET /platform/nutrition-library', () => {
  it('returns image_url for every food, null when there is none', async () => {
    await upload(foodId, validPng());
    const res = await request
      .get('/platform/nutrition-library?search=Test Base Image&limit=50')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);

    const withImage = res.body.items.find((i: any) => i.id === foodId);
    const withoutImage = res.body.items.find((i: any) => i.id === secondFoodId);
    expect(withImage.image_url).toMatch(urlPattern(foodId, foodSlug));
    expect(withoutImage).toBeDefined();
    expect(withoutImage.image_url).toBeNull();
  });
});

// ─── The backfill script (#715 §3, §4) ───────────────────────────────────────

describe('backfillBaseNutritionImages()', () => {
  const silent = () => {};
  /**
   * Scoped to this file's own foods with `--only`, so the run neither depends on
   * nor rewrites whatever else the test database's base library holds.
   */
  const run = (overrides: Partial<Parameters<typeof backfillBaseNutritionImages>[0]> = {}) =>
    backfillBaseNutritionImages(
      { dryRun: false, force: false, fromDir: null, limit: null, ids: [foodId, secondFoodId], ...overrides },
      silent,
    );

  it('parses its flags', () => {
    expect(parseArgs(['--dry-run', '--force', '--from', '/tmp/art', '--limit', '5'])).toEqual({
      dryRun: true, force: true, fromDir: '/tmp/art', limit: 5, ids: null,
    });
    expect(parseArgs(['--only', '3, 4'])).toMatchObject({ ids: [3, 4] });
    expect(() => parseArgs(['--only', 'chicken'])).toThrow(/food ids/);
    expect(parseArgs(['--from=/tmp/art', '--limit=2'])).toMatchObject({ fromDir: '/tmp/art', limit: 2 });
    expect(() => parseArgs(['--limit', '0'])).toThrow(/positive integer/);
  });

  it('generates, uploads and persists an image for every base food that has none', async () => {
    const counters = await run();

    expect(counters.discovered).toBe(2);
    expect(counters.generated).toBe(2);
    expect(counters.failed).toEqual([]);
    expect(await imageUrlOf(foodId)).toMatch(urlPattern(foodId, foodSlug));
    expect(await imageUrlOf(secondFoodId)).toMatch(urlPattern(secondFoodId, 'Test-Base-Image-Salmon-Atlantic'));
  });

  it('never touches a gym-owned food', async () => {
    await backfillBaseNutritionImages({ dryRun: false, force: false, fromDir: null, limit: null, ids: null }, silent);
    expect(await imageUrlOf(gymFoodId)).toBeNull();
    const keys = sentCommands('put').map((c: any) => c.input.Key);
    expect(keys.every((k: string) => k.startsWith('cordel/'))).toBe(true);
  });

  it('is idempotent — a second run re-uploads nothing', async () => {
    await run();
    const firstUrl = await imageUrlOf(foodId);
    sendMock.mockClear();

    const second = await run();
    expect(second.alreadyPresent).toBe(second.discovered);
    expect(second.uploaded).toBe(0);
    expect(sentCommands('put')).toHaveLength(0);
    expect(await imageUrlOf(foodId)).toBe(firstUrl);
  });

  it('regenerates when --force is passed, rewriting each food\'s own key', async () => {
    // The counterpart of the replacement case above: the key belongs to the
    // food, so a forced regeneration re-uploads to the same keys and deletes
    // none of them.
    await run();
    const previousKeys = [await imageUrlOf(foodId), await imageUrlOf(secondFoodId)]
      .map((u) => (u as string).slice(`${R2_ENDPOINT}/${R2_BUCKET}/`.length));
    sendMock.mockClear();
    const forced = await run({ force: true });
    expect(forced.uploaded).toBe(forced.discovered);
    expect(
      sentCommands('put')
        .map((c: any) => c.input.Key as string)
        .filter((k: string) => !k.endsWith('/'))
        .sort(),
    ).toEqual([...previousKeys, ...previousKeys.map(thumbOf)].sort());
    expect(sentCommands('delete')).toHaveLength(0);
  });

  it('uploads nothing in a dry run', async () => {
    const counters = await run({ dryRun: true });
    expect(counters.generated).toBe(2);
    expect(counters.uploaded).toBe(0);
    expect(sentCommands('put')).toHaveLength(0);
    expect(await imageUrlOf(foodId)).toBeNull();
  });

  it('keeps going after one food fails, and reports it with its id and name', async () => {
    let attempt = 0;
    sendMock.mockReset();
    sendMock.mockImplementation((command: any) => {
      if (command?.__type !== 'put') return Promise.resolve({});
      // The folder markers go first; fail the first real object only.
      if (String(command.input.Key).endsWith('/')) return Promise.resolve({});
      attempt += 1;
      return attempt === 1 ? Promise.reject(new Error('R2 rejected this object')) : Promise.resolve({});
    });

    const counters = await run();
    expect(counters.failed).toHaveLength(1);
    expect(counters.failed[0]).toMatchObject({ id: expect.any(Number), name: expect.any(String) });
    expect(counters.failed[0].error).toContain('R2 rejected this object');
    // Every other food still got its image.
    expect(counters.uploaded).toBe(counters.discovered - 1);
  });

  it('prefers supplied artwork from --from over a generated illustration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nutrition-art-'));
    try {
      const supplied = encodePngRgba(
        BASE_NUTRITION_IMAGE_SIZE,
        BASE_NUTRITION_IMAGE_SIZE,
        Buffer.alloc(BASE_NUTRITION_IMAGE_SIZE * BASE_NUTRITION_IMAGE_SIZE * 4, 0x11),
      );
      writeFileSync(join(dir, `${foodId}.png`), supplied);

      const counters = await run({ fromDir: dir });
      expect(counters.supplied).toBe(1);

      const put = sentCommands('put').find((c: any) => String(c.input.Key).endsWith(`-${foodSlug}.webp`));
      expect(put.input.ContentType).toBe('image/webp');
      expect((await sharp(put.input.Body).metadata()).width).toBe(1080);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to run against an unconfigured deployment unless it is a dry run', async () => {
    for (const key of R2_ENV_KEYS) delete process.env[key];
    await expect(run()).rejects.toThrow(/CLOUDFLARE_R2/);
  });
});
