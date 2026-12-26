// #4782 — the script that moves stored Member and Staff photos to addresses without the
// person's name: copy, re-point the row, then delete; safe to run again; dry run; orphans.
//
// The bucket is a Map behind the mocked S3 client, so each case asserts on what is left in it.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { migratePersonPhotoKeys } from '../api/person-photo-key-migration';

const bucket = vi.hoisted(() => new Map<string, { body: string; modified: Date }>());
const hooks = vi.hoisted(() => ({ before: async (_type: string, _key: string): Promise<void> => {} }));

vi.mock('@aws-sdk/client-s3', () => {
  const command = (type: string) => vi.fn().mockImplementation(function (input) { return { type, input }; });
  return {
    S3Client: vi.fn().mockImplementation(function () {
      return {
        send: async ({ type, input }: any) => {
          await hooks.before(type, input.Key ?? input.Prefix);
          if (type === 'copy') {
            const from = decodeURIComponent(input.CopySource).split('/').slice(1).join('/');
            const source = bucket.get(from);
            if (!source) throw new Error('NoSuchKey');
            bucket.set(input.Key, { body: source.body, modified: new Date() });
          } else if (type === 'delete') {
            bucket.delete(input.Key);
          } else if (type === 'list') {
            return {
              Contents: [...bucket].filter(([key]) => key.startsWith(input.Prefix))
                .map(([Key, object]) => ({ Key, Size: 1, LastModified: object.modified })),
            };
          }
          return {};
        },
      };
    }),
    PutObjectCommand: command('put'),
    GetObjectCommand: command('get'),
    DeleteObjectCommand: command('delete'),
    CopyObjectCommand: command('copy'),
    ListObjectsV2Command: command('list'),
  };
});

const ENV = {
  CLOUDFLARE_R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'test-key-id',
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'test-secret',
  CLOUDFLARE_R2_BUCKET: 'test-bucket',
  CLOUDFLARE_R2_PUBLIC_URL: 'https://media.test',
};
const originalEnv = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));
const url = (key: string) => `https://media.test/${key}`;
const legacyUrl = (key: string) => `https://example.r2.cloudflarestorage.com/test-bucket/${key}`;
const LONG_AGO = new Date('2026-01-01T00:00:00Z');

let gymId: string;
let prefix: string;
let memberId: number;
let staffId: number;

type Table = 'members' | 'staff';
const store = (key: string, body: string, modified = LONG_AGO) => { bucket.set(key, { body, modified }); };
const point = (table: Table, id: number, image: string | null, thumb: string | null) =>
  db.query(`UPDATE ${table} SET image_url = ?, image_thumbnail_url = ? WHERE id = ?`, [image, thumb, id]);
async function keysOf(table: Table, id: number) {
  const { rows } = await db.query<any>(`SELECT image_url, image_thumbnail_url FROM ${table} WHERE id = ?`, [id]);
  const key = (value: string | null) => value && value.replace('https://media.test/', '');
  return { image: key(rows[0].image_url), thumb: key(rows[0].image_thumbnail_url) };
}
const run = (options: { execute: boolean; deleteOrphans?: boolean; log?: (line: string) => void }) =>
  migratePersonPhotoKeys({ gymId, ...options });

const memberKey = () => `${prefix}/members/${memberId}-Maria-Perez.webp`;
const memberThumb = () => `${prefix}/members/${memberId}-Maria-Perez-thumbnail.webp`;
const staffKey = () => `${prefix}/staff/${staffId}-Ana-Lopez.webp`;
const staffThumb = () => `${prefix}/staff/${staffId}-Ana-Lopez-thumbnail.webp`;

beforeAll(async () => {
  Object.assign(process.env, ENV);
  gymId = await createTestGym('PhotoKeysGym');
  prefix = `gyms/${gymId}-PhotoKeysGym`;
  await db.query('UPDATE gyms SET storage_folder_prefix = ? WHERE id = ?', [prefix, gymId]);
  memberId = (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'María Pérez', `photo-keys-${gymId}@test.local`])).insertId;
  staffId = (await db.query(
    `INSERT INTO staff (gym_id, first_name, last_name, email, profile, hire_date, created_by)
     VALUES (?, 'Ana', 'López', ?, 'trainer_performance', '2026-01-01', 'test')`,
    [gymId, `photo-keys-staff-${gymId}@test.local`])).insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await db.end();
});

beforeEach(async () => {
  hooks.before = async () => {};
  bucket.clear();
  store(memberKey(), 'member master');
  store(memberThumb(), 'member thumb');
  store(staffKey(), 'staff master');
  store(staffThumb(), 'staff thumb');
  await point('members', memberId, url(memberKey()), url(memberThumb()));
  await point('staff', staffId, url(staffKey()), url(staffThumb()));
  await db.query('UPDATE members SET deleted_at = NULL WHERE id = ?', [memberId]);
});

describe('migratePersonPhotoKeys', () => {
  it('changes nothing in a dry run, and names nobody in the log', async () => {
    const before = [...bucket.keys()];
    const lines: string[] = [];
    const report = await run({ execute: false, deleteOrphans: true, log: (line) => lines.push(line) });
    expect(report).toMatchObject({ photos: 2, planned: 2, moved: 0, failed: [], orphans: [] });
    expect([...bucket.keys()]).toEqual(before);
    expect((await keysOf('members', memberId)).image).toBe(memberKey());
    expect(lines).toHaveLength(2);
    expect(lines.join()).not.toMatch(/Maria|Ana/);
  });

  it('moves both sizes of both kinds, and a second run changes nothing', async () => {
    const report = await run({ execute: true });
    expect(report).toMatchObject({ photos: 2, planned: 2, moved: 2, failed: [], leftover: [] });
    const member = await keysOf('members', memberId);
    const staff = await keysOf('staff', staffId);
    expect(member.image).toMatch(new RegExp(`^${prefix}/members/${memberId}-[0-9a-f]{32}\\.webp$`));
    expect(member.thumb).toBe(member.image!.replace('.webp', '-thumbnail.webp'));
    expect(staff.image).toMatch(new RegExp(`^${prefix}/staff/${staffId}-[0-9a-f]{32}\\.webp$`));
    expect(bucket.get(member.image!)?.body).toBe('member master');
    expect(bucket.get(member.thumb!)?.body).toBe('member thumb');
    expect(bucket.get(staff.thumb!)?.body).toBe('staff thumb');
    expect(bucket.size).toBe(4);

    const again = await run({ execute: true });
    expect(again).toMatchObject({ photos: 2, planned: 0, moved: 0, unchanged: 2, orphans: [] });
    expect(await keysOf('members', memberId)).toEqual(member);
    expect(await keysOf('staff', staffId)).toEqual(staff);
    expect(bucket.size).toBe(4);
  });

  it('moves the photo of a deleted Member, and an old PNG with no thumbnail under its own extension', async () => {
    const png = `${prefix}/members/${memberId}-Maria-Perez.png`;
    store(png, 'png master');
    await point('members', memberId, legacyUrl(png), null);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [memberId]);
    expect((await run({ execute: true })).moved).toBe(2);
    const { image, thumb } = await keysOf('members', memberId);
    expect(image).toMatch(/-[0-9a-f]{32}\.png$/);
    expect(thumb).toBeNull();
    expect(bucket.has(png)).toBe(false);
  });

  it('keeps the old pair, reports it and leaves no copy behind when a copy fails', async () => {
    bucket.delete(memberThumb());
    const report = await run({ execute: true });
    expect(report.failed).toEqual([expect.objectContaining({ entity: 'member', id: memberId, step: 'copy' })]);
    expect(await keysOf('members', memberId)).toEqual({ image: memberKey(), thumb: memberThumb() });
    expect([...bucket.keys()].filter((key) => key.includes('/members/'))).toEqual([memberKey()]);
    expect(report.moved).toBe(1);
  });

  it('leaves alone a photo replaced while it was being copied', async () => {
    const replacement = `${prefix}/members/${memberId}-${'a'.repeat(32)}.webp`;
    hooks.before = async (type, key) => {
      if (type === 'copy' && key.includes('/members/')) await point('members', memberId, url(replacement), null);
    };
    const report = await run({ execute: true });
    expect(report).toMatchObject({ changed: 1, moved: 1 });
    expect((await keysOf('members', memberId)).image).toBe(replacement);
    expect([...bucket.keys()].filter((key) => key.includes('/members/')).sort()).toEqual([memberKey(), memberThumb()].sort());
  });

  it('skips a photo that is not in the gym folder', async () => {
    await point('members', memberId, 'https://example.org/x.png', null);
    expect(await run({ execute: true })).toMatchObject({ skipped: 1, moved: 1 });
    expect((await keysOf('members', memberId)).image).toBe('https://example.org/x.png');
  });

  it('lists what no row points at, and deletes it only when asked', async () => {
    const orphan = `${prefix}/members/${memberId}-Old-Name.webp`;
    const recent = `${prefix}/members/${memberId}-${'b'.repeat(32)}.webp`;
    store(`${prefix}/members/`, '');
    store(orphan, 'left behind');
    store(recent, 'an upload in progress', new Date());
    expect((await run({ execute: true })).orphans).toEqual([orphan]);
    expect(bucket.has(orphan)).toBe(true);

    const report = await run({ execute: true, deleteOrphans: true });
    expect(report).toMatchObject({ orphans: [orphan], orphansDeleted: 1 });
    expect(bucket.has(orphan)).toBe(false);
    expect(bucket.has(recent)).toBe(true);
    expect(bucket.has(`${prefix}/members/`)).toBe(true);
    expect(bucket.has((await keysOf('members', memberId)).image!)).toBe(true);
  });

  it('reports an old object it could not delete, and the next run finds it', async () => {
    hooks.before = async (type, key) => {
      if (type === 'delete' && key === memberKey()) throw new Error('delete refused');
    };
    const report = await run({ execute: true });
    expect(report.moved).toBe(2);
    expect(report.leftover).toEqual([expect.objectContaining({ key: memberKey() })]);
    hooks.before = async () => {};
    expect((await run({ execute: true, deleteOrphans: true })).orphansDeleted).toBe(1);
    expect(bucket.has(memberKey())).toBe(false);
  });
});
