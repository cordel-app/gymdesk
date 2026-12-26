// #4782: moves every stored Member and Staff photo whose address still carries the
// person's name to a random one. Run by `npm run photos:migrate-keys`.
//
// Per person, in this order, so the only copy is never lost:
//   1. copy the master and the thumbnail to their new keys (a failure changes nothing);
//   2. re-point the row at both in one `UPDATE`, guarded on the pair it was read with;
//   3. delete the old objects.
// A second run finds random keys and does nothing. A run that stopped between 1 and 2
// leaves copies no row points at, and one that failed at 3 leaves the old objects: both
// are what the orphan pass below lists, and deletes only when asked to.

import { db } from '../infra/db';
import {
  buildStorageObjectUrl,
  copyStorageObject,
  deleteStorageObject,
  listStorageObjects,
  storageKeyFromObjectUrl,
} from '../infra/storage';
import {
  MEMBERS_FOLDER,
  buildMemberImageKey,
  buildMemberImageThumbnailKey,
  isGymOwnedMemberImageUrl,
  isRandomPhotoKey,
  newPhotoToken,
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

interface PhotoRow {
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
  masterKey: typeof buildMemberImageKey;
  thumbnailKey: typeof buildMemberImageThumbnailKey;
}

// Deleted rows included: a restored person must find their photo.
const KINDS: PhotoKind[] = [
  {
    entity: 'member',
    folder: MEMBERS_FOLDER,
    select: `SELECT id, image_url, image_thumbnail_url FROM members
              WHERE gym_id = ? AND (image_url IS NOT NULL OR image_thumbnail_url IS NOT NULL) ORDER BY id`,
    repoint: `UPDATE members SET image_url = ?, image_thumbnail_url = ?
               WHERE id = ? AND gym_id = ? AND image_url <=> ? AND image_thumbnail_url <=> ?`,
    owned: isGymOwnedMemberImageUrl,
    masterKey: buildMemberImageKey,
    thumbnailKey: buildMemberImageThumbnailKey,
  },
  {
    entity: 'staff',
    folder: STAFF_FOLDER,
    select: `SELECT id, image_url, image_thumbnail_url FROM staff
              WHERE gym_id = ? AND (image_url IS NOT NULL OR image_thumbnail_url IS NOT NULL) ORDER BY id`,
    repoint: `UPDATE staff SET image_url = ?, image_thumbnail_url = ?
               WHERE id = ? AND gym_id = ? AND image_url <=> ? AND image_thumbnail_url <=> ?`,
    owned: isOwnedStaffImageUrl,
    masterKey: buildStaffImageKey,
    thumbnailKey: buildStaffImageThumbnailKey,
  },
];

export interface PersonPhotoKeyMigrationReport {
  /** People with a photo. */
  photos: number;
  /** Photos whose address still carried a name. */
  planned: number;
  moved: number;
  /** Already on a random address. */
  unchanged: number;
  /** The address is not an object of this gym's folder (an external URL): left as stored. */
  skipped: number;
  /** The photo was replaced or removed while it was being copied; the row was left alone. */
  changed: number;
  failed: { entity: string; id: number; step: 'copy' | 'update'; error: string }[];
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

async function movePhoto(
  kind: PhotoKind, gymId: string, prefix: string, row: PhotoRow,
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
  if (held.every(isRandomPhotoKey)) {
    report.unchanged += 1;
    return;
  }
  report.planned += 1;
  // The log names the person by id only: the old key carries their name.
  if (!options.execute) {
    log(`would move ${kind.entity} ${row.id} (gym ${gymId})`);
    return;
  }

  const token = newPhotoToken();
  const newMaster = master && kind.masterKey(prefix, row.id, token, extensionOf(master));
  const newThumbnail = thumbnail && kind.thumbnailKey(prefix, row.id, token, extensionOf(thumbnail));
  const copied: string[] = [];
  try {
    if (master && newMaster) {
      await copyStorageObject(master, newMaster);
      copied.push(newMaster);
    }
    if (thumbnail && newThumbnail) {
      await copyStorageObject(thumbnail, newThumbnail);
      copied.push(newThumbnail);
    }
  } catch (err) {
    report.failed.push({ entity: kind.entity, id: row.id, step: 'copy', error: message(err) });
    await discard(copied, report);
    return;
  }

  let repointed: boolean;
  try {
    const result = await db.query(kind.repoint, [
      newMaster ? buildStorageObjectUrl(newMaster) : row.image_url,
      newThumbnail ? buildStorageObjectUrl(newThumbnail) : row.image_thumbnail_url,
      row.id, gymId, row.image_url, row.image_thumbnail_url,
    ]);
    repointed = result.rowCount > 0;
  } catch (err) {
    // The outcome is unknown (the connection may have dropped after the write), so the
    // copies stay: unreferenced ones are orphans, referenced ones are the photo.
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
    failed: [], leftover: [], orphans: [], orphansDeleted: 0,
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
      const { rows } = await db.query<PhotoRow>(kind.select, [gym.id]);
      report.photos += rows.length;
      for (const row of rows) await movePhoto(kind, gym.id, gym.storage_folder_prefix, row, options, report);
      await sweepOrphans(kind, gym.id, gym.storage_folder_prefix, options, report);
    }
  }
  return report;
}
