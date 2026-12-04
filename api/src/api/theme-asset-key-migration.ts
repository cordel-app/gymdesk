// #3917 stage 2: moves every stored theme asset to its slug-based key
// (`<root>/themes/<theme_id>-<theme_slug>/…`). Run by `npm run themes:migrate-asset-keys`.
//
// Per asset, in this order, so the only copy is never lost:
//   1. copy the object to its new key (a failure changes nothing);
//   2. re-point the row, guarded on the key it was read with (a failure, or a row somebody
//      changed meanwhile, leaves the row on the old object, which is untouched);
//   3. delete the old object, only once no row references it.
// A second run finds the rows already on their new keys and does nothing; a run that stopped
// between 1 and 2 copies again (same key, overwritten) and carries on.

import { db } from '../infra/db';
import { PLATFORM_STORAGE_ROOT, copyStorageObject, deleteStorageObject, ensureStorageFolders } from '../infra/storage';
import { planThemeAssetKeyMoves, type PlannedKeyMove } from '../domain/themeAssetKeyMigration';
import { themeStorageFolderKeys } from '../domain/themeFolders';

export interface ThemeAssetKeyMigrationReport {
  themes: number;
  /** Themes left alone: no slug, or a gym Theme whose gym has no storage folder. */
  skippedThemes: number;
  planned: number;
  moved: number;
  /** The row changed while the object was being copied; nothing was re-pointed. */
  changed: number;
  failed: { move: PlannedKeyMove; step: 'copy' | 'update'; error: string }[];
  /** Moved, but the old object could not be deleted (or is still referenced) and stays. */
  leftover: { key: string; reason: string }[];
}

async function isKeyReferenced(key: string): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM themes
              WHERE logo_object_key = ? OR logo_symbol_object_key = ? OR home_image_object_key = ?)
          + (SELECT COUNT(*) FROM theme_member_images WHERE object_key = ?) AS n`,
    [key, key, key, key],
  );
  return Number(rows[0].n) > 0;
}

/** Re-points the row from `fromKey` to `toKey`; false when it no longer holds `fromKey`. */
async function repoint(move: PlannedKeyMove): Promise<boolean> {
  // A key re-point, not an edit of the Theme: no modifier and no timestamp moves.
  const result = move.asset === 'members_image'
    ? await db.query(
      'UPDATE theme_member_images SET object_key = ? WHERE theme_id = ? AND slot = ? AND object_key = ?',
      [move.toKey, move.themeId, move.slot, move.fromKey],
    )
    : await db.query(
      `UPDATE themes SET ${move.asset} = ? WHERE id = ? AND ${move.asset} = ?`,
      [move.toKey, move.themeId, move.fromKey],
    );
  return result.rowCount > 0;
}

export async function migrateThemeAssetKeys(
  options: { execute: boolean; log?: (line: string) => void },
): Promise<ThemeAssetKeyMigrationReport> {
  const log = options.log ?? (() => {});
  const report: ThemeAssetKeyMigrationReport = {
    themes: 0, skippedThemes: 0, planned: 0, moved: 0, changed: 0, failed: [], leftover: [],
  };

  // Deleted Themes included: a restored Theme must find its assets where its slug says.
  const { rows: themes } = await db.query<any>(
    `SELECT t.id, t.gym_id, t.slug, t.logo_object_key, t.logo_mime, t.logo_symbol_object_key,
            t.home_image_object_key, g.storage_folder_prefix
       FROM themes t LEFT JOIN gyms g ON g.id = t.gym_id
      ORDER BY (t.gym_id IS NOT NULL), t.gym_id, t.created_at, t.id`,
  );
  const { rows: memberRows } = await db.query<{ theme_id: string; slot: string; object_key: string }>(
    'SELECT theme_id, slot, object_key FROM theme_member_images',
  );
  const membersByTheme = new Map<string, { slot: string; object_key: string }[]>();
  for (const row of memberRows) {
    membersByTheme.set(row.theme_id, [...(membersByTheme.get(row.theme_id) ?? []), row]);
  }

  for (const theme of themes) {
    report.themes += 1;
    const folderPrefix: string | null = theme.gym_id === null ? PLATFORM_STORAGE_ROOT : theme.storage_folder_prefix;
    if (!theme.slug || !folderPrefix) {
      report.skippedThemes += 1;
      log(`skipped theme ${theme.id}: ${theme.slug ? 'its gym has no storage folder' : 'no slug'}`);
      continue;
    }
    const moves = planThemeAssetKeyMoves({
      themeId: theme.id,
      slug: theme.slug,
      folderPrefix,
      logoObjectKey: theme.logo_object_key,
      logoMime: theme.logo_mime,
      logoSymbolObjectKey: theme.logo_symbol_object_key,
      homeImageObjectKey: theme.home_image_object_key,
      memberImages: membersByTheme.get(theme.id) ?? [],
    });
    report.planned += moves.length;
    if (moves.length === 0) continue;
    if (!options.execute) {
      for (const move of moves) log(`would move ${move.fromKey} -> ${move.toKey}`);
      continue;
    }

    // The folder markers are what make the new branch visible in the bucket browser; they are
    // not needed for the objects to be stored or read, so a failure here stops nothing.
    await ensureStorageFolders(themeStorageFolderKeys(folderPrefix, theme.id, theme.slug)).catch(() => {});

    for (const move of moves) {
      try {
        await copyStorageObject(move.fromKey, move.toKey);
      } catch (err: any) {
        report.failed.push({ move, step: 'copy', error: String(err?.message ?? err) });
        continue;
      }
      let repointed: boolean;
      try {
        repointed = await repoint(move);
      } catch (err: any) {
        report.failed.push({ move, step: 'update', error: String(err?.message ?? err) });
        continue;
      }
      if (!repointed) {
        // Somebody replaced or removed the asset meanwhile: the row is theirs. The copy is
        // removed unless a row came to reference that key (a replacement uploaded to it).
        report.changed += 1;
        if (!(await isKeyReferenced(move.toKey))) await deleteStorageObject(move.toKey).catch(() => {});
        log(`changed meanwhile, left alone: ${move.fromKey}`);
        continue;
      }
      report.moved += 1;
      log(`moved ${move.fromKey} -> ${move.toKey}`);
      try {
        if (await isKeyReferenced(move.fromKey)) {
          report.leftover.push({ key: move.fromKey, reason: 'still referenced by another row' });
        } else {
          await deleteStorageObject(move.fromKey);
        }
      } catch (err: any) {
        report.leftover.push({ key: move.fromKey, reason: String(err?.message ?? err) });
      }
    }
  }
  return report;
}
