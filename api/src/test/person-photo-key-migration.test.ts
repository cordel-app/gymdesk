// #4782 — the script that moves stored Member and Staff photos to addresses of the current
// format: copy, compare, re-point the row, then delete; safe to run again; dry run; orphans.
//
// The bucket is a Map behind the mocked S3 client, so each case asserts on what is left in it.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { migratePersonPhotoKeys } from '../api/person-photo-key-migration';
import { LOCK_NAME, main } from '../scripts/migrate-person-photo-keys';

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
          } else if (type === 'get') {
            const object = bucket.get(input.Key);
            if (!object) throw new Error('NoSuchKey');
            return { Body: { transformToByteArray: async () => Buffer.from(object.body) } };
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
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const memberObjects = () => [...bucket.keys()].filter((key) => key.includes('/members/')).sort();
const staffKey = () => `${prefix}/staff/${staffId}-Ana-Lopez.webp`;
const staffThumb = () => `${prefix}/staff/${staffId}-Ana-Lopez-thumbnail.webp`;

beforeAll(async () => {
  Object.assign(process.env, ENV);
  gymId = await createTestGym('PhotoKeysGym');
  prefix = `gyms/${gymId}-PhotoKeysGym`;
  await db.query('UPDATE gyms SET storage_folder_prefix = ? WHERE id = ?', [prefix, gymId]);
  memberId = (await db.query("INSERT INTO members (gym_id, name, first_name, last_name, email) VALUES (?, ?, 'María', 'Pérez', ?)",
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
    expect(member.image).toMatch(new RegExp(`^${prefix}/members/${memberId}-MaPe-${UUID}\\.webp$`));
    expect(member.thumb).toBe(member.image!.replace('-MaPe-', '-MaPe-thumbnail-'));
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
    expect(image).toMatch(new RegExp(`-MaPe-${UUID}\\.png$`));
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

  it('moves a Member photo stored under the previous random address, and leaves Staff alone there', async () => {
    const token = 'c'.repeat(32);
    const oldPair = [`${prefix}/members/${memberId}-${token}.webp`, `${prefix}/members/${memberId}-${token}-thumbnail.webp`];
    const staffPair = [`${prefix}/staff/${staffId}-${token}.webp`, `${prefix}/staff/${staffId}-${token}-thumbnail.webp`];
    bucket.clear();
    for (const key of [...oldPair, ...staffPair]) store(key, key);
    await point('members', memberId, url(oldPair[0]), url(oldPair[1]));
    await point('staff', staffId, url(staffPair[0]), url(staffPair[1]));
    expect(await run({ execute: true })).toMatchObject({ moved: 1, unchanged: 1 });
    const { image, thumb } = await keysOf('members', memberId);
    expect(image).toMatch(new RegExp(`-MaPe-${UUID}\\.webp$`));
    expect(memberObjects()).toEqual([image, thumb].sort());
    expect(await keysOf('staff', staffId)).toEqual({ image: staffPair[0], thumb: staffPair[1] });
  });

  it('changes no row and deletes no original when a copy differs from its source', async () => {
    hooks.before = async (type, key) => {
      const copy = key.includes('-MaPe-thumbnail-') && bucket.get(key);
      if (type === 'get' && copy) copy.body = 'truncated';
    };
    const report = await run({ execute: true });
    expect(report.failed).toEqual([expect.objectContaining({ entity: 'member', id: memberId, step: 'verify' })]);
    expect(await keysOf('members', memberId)).toEqual({ image: memberKey(), thumb: memberThumb() });
    expect(memberObjects()).toEqual([memberKey(), memberThumb()].sort());
  });

  it('finishes with the copies an interrupted run left, making no second pair', async () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const left = `${prefix}/members/${memberId}-MaPe-${uuid}.webp`;
    // Another photo's leftover, first in the listing: its content rules it out.
    const other = `${prefix}/members/${memberId}-MaPe-11111111-1111-4111-8111-111111111111.webp`;
    store(other, 'an older photo');
    store(left, 'member master', new Date());
    expect((await run({ execute: true })).moved).toBe(2);
    const { image, thumb } = await keysOf('members', memberId);
    expect(image).toBe(left);
    expect(thumb).toBe(`${prefix}/members/${memberId}-MaPe-thumbnail-${uuid}.webp`);
    expect(bucket.get(thumb!)?.body).toBe('member thumb');
    expect(memberObjects()).toEqual([left, other, thumb].sort());
  });

  it('reports a photo two Members point at, and moves neither', async () => {
    const twin = (await db.query('INSERT INTO members (gym_id, name, email, image_url) VALUES (?, ?, ?, ?)',
      [gymId, 'Twin', `photo-keys-twin-${gymId}@test.local`, url(memberKey())])).insertId;
    try {
      const report = await run({ execute: true });
      expect(report.ambiguous.map((a) => a.id).sort()).toEqual([memberId, twin].sort());
      expect(report.moved).toBe(1);
      expect(memberObjects()).toEqual([memberKey(), memberThumb()].sort());
      expect((await keysOf('members', twin)).image).toBe(memberKey());
    } finally {
      await db.query('DELETE FROM members WHERE id = ?', [twin]);
    }
  });

  it('leaves alone a photo replaced while it was being copied', async () => {
    const replacement = `${prefix}/members/${memberId}-MaPe-550e8400-e29b-41d4-a716-446655440000.webp`;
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

// #4842 — the command every API deploy runs.
describe('migrate-person-photo-keys --execute --no-keys', () => {
  async function runCommand(...args: string[]) {
    const lines: string[] = [];
    const record = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
    const out = vi.spyOn(console, 'log').mockImplementation(record);
    const err = vi.spyOn(console, 'error').mockImplementation(record);
    const before = process.exitCode;
    process.exitCode = undefined;
    try {
      await main([...args, `--gym=${gymId}`]);
      return { log: lines.join('\n'), exitCode: process.exitCode };
    } finally {
      process.exitCode = before;
      out.mockRestore();
      err.mockRestore();
    }
  }
  const deployRun = () => runCommand('--execute', '--no-keys');

  it('moves the photos, and the next deploy finds nothing to do', async () => {
    const first = await deployRun();
    expect(first.exitCode).toBeUndefined();
    expect(first.log).toContain('2 moved');
    expect((await keysOf('members', memberId)).image).toMatch(new RegExp(`-MaPe-${UUID}\\.webp$`));
    expect((await deployRun()).log).toContain('0 to move, 0 moved, 2 already current');
  });

  it('names nobody when a photo fails, an old object stays or an orphan is found', async () => {
    store(`${prefix}/members/${memberId}-Old-Name.webp`, 'left behind');
    hooks.before = async (type, key) => {
      if (type === 'copy' && key.includes('/members/')) throw new Error(`refused ${memberKey()}`);
      if (type === 'delete') throw new Error(`refused ${key}`);
    };
    const { log, exitCode } = await deployRun();
    expect(exitCode).toBe(1);
    expect(log).toContain(`FAILED (copy) member ${memberId}`);
    // The Staff photo moved; its two old objects stayed and count as orphans too.
    expect(log).toMatch(/2 objects left, 3 orphans \(0 deleted\)/);
    expect(log).not.toMatch(/Maria|Perez|Ana|Lopez|Old-Name/);
    // By hand, without the flag, the same run does name the objects.
    expect((await runCommand('--execute')).log).toContain('Old-Name');
  });

  it('names nobody when the whole run stops', async () => {
    hooks.before = async (type) => { if (type === 'list') throw new Error(`refused ${memberKey()}`); };
    const { log, exitCode } = await deployRun();
    expect(exitCode).toBe(1);
    expect(log).toContain('The run stopped');
    expect(log).not.toMatch(/Maria|Perez/);
  });

  it('does nothing while another run is moving the photos', async () => {
    await db.withNamedLock(LOCK_NAME, 0, async () => {
      const { log, exitCode } = await deployRun();
      expect(log).toContain('nothing was done');
      expect(exitCode).toBeUndefined();
    });
    expect((await keysOf('members', memberId)).image).toBe(memberKey());
  });
});
