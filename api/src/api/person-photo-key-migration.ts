// #4782: moves every stored Member and Staff photo to an address of the current format:
// `<id>-<initials>-<uuid>` for a Member, `<id>-<random token>` for Staff. Run by
// `npm run photos:migrate-keys`.
//
// Per person, in this order, so the only copy is never lost:
//   1. copy the master and the thumbnail to their new keys and compare each copy with its
//      source, byte for byte (a failure changes nothing);
//   2. re-point the row at both in one `UPDATE`, guarded on the pair it was read with;
//   3. delete the old objects.
// A second run finds current keys and does nothing. A run that stopped between 1 and 2
// leaves copies no row points at: the next run finds them by their name and content and
// finishes with them, so a retry makes no duplicates. One that stopped before 3 leaves the
// old objects, which the orphan pass below lists, and deletes only when asked to.

import { db } from '../infra/db';
import {
  buildStorageObjectUrl,
  copyStorageObject,
  deleteStorageObject,
  getStorageObject,
  listStorageObjects,
  storageKeyFromObjectUrl,
} from '../infra/storage';
import {
  MEMBERS_FOLDER,
  buildMemberImageKey,
  buildMemberImageThumbnailKey,
  isGymOwnedMemberImageUrl,
  isRandomPhotoKey,
  memberPhotoUuid,
  newMemberPhotoUuid,
  newPhotoToken,
  type MemberPhotoSubject,
} from '../domain/memberImages';
import {
  STAFF_FOLDER,
  buildStaffImageKey,
  buildStaffImageThumbnailKey,
  isOwnedStaffImageUrl,
} from '../domain/staffImages';

/** An unreferenced object younger than this may belong to an upload still in progress. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_LISTED_OBJECTS = 200_000;

interface PhotoRow extends MemberPhotoSubject {
  id: number;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

interface PhotoKind {
  entity: 'member' | 'staff';
  folder: string;
  select: string;
  repoint: string;
  owned: (url: string | null, prefix: string) => boolean;
  /** The random part of a new pair of keys. */
  newToken: () => string;
  /** The random part of a key already in the current format, null for any other key. */
  tokenOf: (key: string) => string | null;
  masterKey: typeof buildMemberImageKey;
  thumbnailKey: typeof buildMemberImageThumbnailKey;
}

// Deleted rows included: a restored person must find their photo.
const KINDS: PhotoKind[] = [
  {
    entity: 'member',
    folder: MEMBERS_FOLDER,
    select: `SELECT id, first_name, last_name, image_url, image_thumbnail_url FROM members
              WHERE gym_id = ? AND (image_url IS NOT NULL OR image_thumbnail_url IS NOT NULL) ORDER BY id`,
    repoint: `UPDATE members SET image_url = ?, image_thumbnail_url = ?
               WHERE id = ? AND gym_id = ? AND image_url <=> ? AND image_thumbnail_url <=> ?`,
    owned: isGymOwnedMemberImageUrl,
    newToken: newMemberPhotoUuid,
    tokenOf: memberPhotoUuid,
    masterKey: buildMemberImageKey,
    thumbnailKey: buildMemberImageThumbnailKey,
  },
  {
    entity: 'staff',
    folder: STAFF_FOLDER,
    select: `SELECT id, first_name, last_name, image_url, image_thumbnail_url FROM staff
              WHERE gym_id = ? AND (image_url IS NOT NULL OR image_thumbnail_url IS NOT NULL) ORDER BY id`,
    repoint: `UPDATE staff SET image_url = ?, image_thumbnail_url = ?
               WHERE id = ? AND gym_id = ? AND image_url <=> ? AND image_thumbnail_url <=> ?`,
    owned: isOwnedStaffImageUrl,
    newToken: newPhotoToken,
    tokenOf: (key) => (isRandomPhotoKey(key) ? /-([0-9a-f]{32})/.exec(key.slice(key.lastIndexOf('/')))?.[1] ?? null : null),
    masterKey: (prefix, staff, token, extension) => buildStaffImageKey(prefix, staff.id, token, extension),
    thumbnailKey: (prefix, staff, token, extension) => buildStaffImageThumbnailKey(prefix, staff.id, token, extension),
  },
];

export interface PersonPhotoKeyMigrationReport {
  /** People with a photo. */
  photos: number;
  /** Photos whose address is of an earlier format. */
  planned: number;
  moved: number;
  /** Already on an address of the current format. */
  unchanged: number;
  /** The address is not an object of this gym's folder (an external URL): left as stored. */
  skipped: number;
  /** The photo was replaced or removed while it was being copied; the row was left alone. */
  changed: number;
  /** `copy` covers a missing source object, `verify` a copy that differs from its source. */
  failed: { entity: string; id: number; step: 'copy' | 'verify' | 'update'; error: string }[];
  /** People whose photo object another row points at too: left for a person to decide. */
  ambiguous: { entity: string; id: number }[];
  /** Moved, but the old object could not be deleted. */
  leftover: { key: string; reason: string }[];
  /** Objects in the photo folders that no row points at, older than a day. */
  orphans: string[];
  orphansDeleted: number;
}

interface Options {
  execute: boolean;
  /** Also delete the orphans; without `execute` they are only listed. */
  deleteOrphans?: boolean;
  /** Only this gym; every gym with a storage folder otherwise. */
  gymId?: string;
  log?: (line: string) => void;
}

const message = (err: any) => String(err?.message ?? err);
const extensionOf = (key: string) => /\.([a-z0-9]+)$/i.exec(key)?.[1].toLowerCase() ?? 'webp';

async function discard(keys: string[], report: PersonPhotoKeyMigrationReport): Promise<void> {
  for (const key of keys) {
    try {
      await deleteStorageObject(key);
    } catch (err) {
      report.leftover.push({ key, reason: message(err) });
    }
  }
}

/** One object to move: where it is and where it goes. */
interface Move { from: string; to: string }

const sameObject = async (a: string, b: string): Promise<boolean> => {
  const [left, right] = [await getStorageObject(a), await getStorageObject(b)];
  return left.body.equals(right.body);
};

/**
 * Where the pair goes. The copies an interrupted run left are taken up again: keys of this
 * person that `existing` holds, no part of the stored photo, and equal to it in content.
 */
async function planMoves(
  kind: PhotoKind, prefix: string, row: PhotoRow, master: string | null, thumbnail: string | null, existing: Set<string>,
): Promise<{ master: Move | null; thumbnail: Move | null; resumed: boolean }> {
  const planFor = (token: string, resumed: boolean) => ({
    resumed,
    master: master ? { from: master, to: kind.masterKey(prefix, row, token, extensionOf(master)) } : null,
    thumbnail: thumbnail ? { from: thumbnail, to: kind.thumbnailKey(prefix, row, token, extensionOf(thumbnail)) } : null,
  });
  const own = `${prefix}/${kind.folder}/${row.id}-`;
  const tokens = new Set([...existing].filter((key) => key.startsWith(own)).map(kind.tokenOf));
  for (const token of tokens) {
    if (!token) continue;
    const plan = planFor(token, true);
    const copies = [plan.master, plan.thumbnail].filter((m): m is Move => m !== null && existing.has(m.to));
    if (copies.length === 0 || copies.some((m) => m.to === master || m.to === thumbnail)) continue;
    let same = true;
    for (const { from, to } of copies) same = same && await sameObject(from, to);
    if (same) return plan;
  }
  return planFor(kind.newToken(), false);
}

async function movePhoto(
  kind: PhotoKind, gymId: string, prefix: string, row: PhotoRow, existing: Set<string>, shared: Set<string>,
  options: Options, report: PersonPhotoKeyMigrationReport,
): Promise<void> {
  const log = options.log ?? (() => {});
  const master = kind.owned(row.image_url, prefix) ? storageKeyFromObjectUrl(row.image_url) : null;
  const thumbnail = kind.owned(row.image_thumbnail_url, prefix) ? storageKeyFromObjectUrl(row.image_thumbnail_url) : null;
  const held = [master, thumbnail].filter((key): key is string => key !== null);
  if (held.length === 0) {
    report.skipped += 1;
    return;
  }
  if (held.every((key) => kind.tokenOf(key) !== null)) {
    report.unchanged += 1;
    return;
  }
  // Moving it would delete the object under the other row.
  if (held.some((key) => shared.has(key))) {
    report.ambiguous.push({ entity: kind.entity, id: row.id });
    return;
  }
  report.planned += 1;
  // The log names the person by id only: the old key carries their name.
  if (!options.execute) {
    log(`would move ${kind.entity} ${row.id} (gym ${gymId})`);
    return;
  }

  const copied: string[] = [];
  let step: 'copy' | 'verify' = 'copy';
  let plan: Awaited<ReturnType<typeof planMoves>>;
  try {
    plan = await planMoves(kind, prefix, row, master, thumbnail, existing);
    const moves = [plan.master, plan.thumbnail].filter((move): move is Move => move !== null);
    for (const { from, to } of moves) {
      if (existing.has(to)) continue;
      await copyStorageObject(from, to);
      // Only a pair this run started is this run's to discard.
      if (!plan.resumed) copied.push(to);
    }
    step = 'verify';
    for (const { from, to } of moves) {
      if (!await sameObject(from, to)) throw new Error('The copy differs from its source');
    }
  } catch (err) {
    report.failed.push({ entity: kind.entity, id: row.id, step, error: message(err) });
    await discard(copied, report);
    return;
  }

  let repointed: boolean;
  try {
    const result = await db.query(kind.repoint, [
      plan.master ? buildStorageObjectUrl(plan.master.to) : row.image_url,
      plan.thumbnail ? buildStorageObjectUrl(plan.thumbnail.to) : row.image_thumbnail_url,
      row.id, gymId, row.image_url, row.image_thumbnail_url,
    ]);
    repointed = result.rowCount > 0;
  } catch (err) {
    // The outcome is unknown (the connection may have dropped after the write), so the
    // copies stay: the next run takes up unreferenced ones, referenced ones are the photo.
    report.failed.push({ entity: kind.entity, id: row.id, step: 'update', error: message(err) });
    return;
  }
  if (!repointed) {
    report.changed += 1;
    await discard(copied, report);
    log(`changed meanwhile, left alone: ${kind.entity} ${row.id}`);
    return;
  }
  report.moved += 1;
  log(`moved ${kind.entity} ${row.id} (gym ${gymId})`);
  await discard(held, report);
}

/**
 * Lists what sits in the gym's photo folder with no row pointing at it: a replaced or
 * removed photo whose delete failed. A stored URL counts as a reference whatever origin it
 * was written with, so a photo stored under an older public address is never an orphan.
 */
async function sweepOrphans(
  kind: PhotoKind, gymId: string, prefix: string, options: Options, report: PersonPhotoKeyMigrationReport,
): Promise<void> {
  const folder = `${prefix}/${kind.folder}/`;
  // Listed before the rows are read, so an upload that lands in between is seen as referenced.
  const objects = await listStorageObjects(folder, MAX_LISTED_OBJECTS);
  const { rows } = await db.query<PhotoRow>(kind.select, [gymId]);
  const referenced = new Set<string>();
  for (const url of rows.flatMap((r) => [r.image_url, r.image_thumbnail_url])) {
    const at = url ? url.indexOf(folder) : -1;
    if (url && at >= 0) referenced.add(url.slice(at).split(/[?#]/)[0]);
  }
  const oldest = Date.now() - ORPHAN_MIN_AGE_MS;
  for (const { key, lastModified } of objects) {
    if (key.endsWith('/') || referenced.has(key)) continue;
    if (!lastModified || lastModified.getTime() > oldest) continue;
    report.orphans.push(key);
    if (!options.execute || !options.deleteOrphans) continue;
    try {
      await deleteStorageObject(key);
      report.orphansDeleted += 1;
    } catch (err) {
      report.leftover.push({ key, reason: message(err) });
    }
  }
}

export async function migratePersonPhotoKeys(options: Options): Promise<PersonPhotoKeyMigrationReport> {
  const report: PersonPhotoKeyMigrationReport = {
    photos: 0, planned: 0, moved: 0, unchanged: 0, skipped: 0, changed: 0,
    failed: [], ambiguous: [], leftover: [], orphans: [], orphansDeleted: 0,
  };
  // Deleted gyms included: their people's photos are still at public addresses.
  const { rows: gyms } = await db.query<{ id: string; storage_folder_prefix: string }>(
    `SELECT id, storage_folder_prefix FROM gyms
      WHERE storage_folder_prefix IS NOT NULL AND storage_folder_prefix <> ''
        ${options.gymId ? 'AND id = ?' : ''} ORDER BY id`,
    options.gymId ? [options.gymId] : [],
  );
  for (const gym of gyms) {
    for (const kind of KINDS) {
      const folder = `${gym.storage_folder_prefix}/${kind.folder}/`;
      const existing = new Set(options.execute
        ? (await listStorageObjects(folder, MAX_LISTED_OBJECTS)).map(({ key }) => key) : []);
      const { rows } = await db.query<PhotoRow>(kind.select, [gym.id]);
      report.photos += rows.length;
      const seen = new Set<string>();
      const shared = new Set<string>();
      for (const row of rows) {
        for (const key of new Set([row.image_url, row.image_thumbnail_url].map(storageKeyFromObjectUrl))) {
          if (!key) continue;
          if (seen.has(key)) shared.add(key);
          seen.add(key);
        }
      }
      for (const row of rows) {
        await movePhoto(kind, gym.id, gym.storage_folder_prefix, row, existing, shared, options, report);
      }
      await sweepOrphans(kind, gym.id, gym.storage_folder_prefix, options, report);
    }
  }
  return report;
}
