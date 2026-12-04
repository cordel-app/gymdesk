/**
 * #3917 stage 2 — moves the stored theme assets (logo, logo symbol, Home Image, Members App
 * backgrounds) from their name-based folders to `themes/<theme_id>-<theme_slug>/…`.
 *
 *   npm run themes:migrate-asset-keys -- [--execute]
 *
 * A dry run unless `--execute`. Safe to run again: an asset already on its slug-based key is
 * left alone, a failed copy or row update leaves the row on its old object, and an old object
 * is deleted only after its row points at the copy. The exit code is non-zero when an asset
 * could not be moved; an old object that could not be deleted is listed and does not fail the
 * run (nothing references it any more).
 *
 * A script and not a Knex migration: it reads and writes the bucket. Against a deployed bucket
 * it runs from the VPS as `node dist/scripts/migrate-theme-asset-keys.js`; `import
 * 'dotenv/config'` comes first for the reason `import-free-exercise-db.ts` documents.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { getMissingStorageConfigKeys, isStorageConfigured } from '../infra/storage';
import { migrateThemeAssetKeys } from '../api/theme-asset-key-migration';

async function main() {
  const execute = process.argv.includes('--execute');
  if (!isStorageConfigured()) {
    console.error(`Cloudflare storage is not configured (missing: ${getMissingStorageConfigKeys().join(', ')}).`);
    process.exitCode = 1;
    return;
  }
  const report = await migrateThemeAssetKeys({ execute, log: (line) => console.log(line) });
  console.log(
    `${execute ? 'Migrated' : 'Dry run —'} ${report.themes} themes (${report.skippedThemes} skipped), `
    + `${report.planned} assets to move, ${report.moved} moved, ${report.changed} changed meanwhile, `
    + `${report.failed.length} failed, ${report.leftover.length} old objects left.`,
  );
  for (const f of report.failed) console.error(`FAILED (${f.step}) ${f.move.fromKey} -> ${f.move.toKey}: ${f.error}`);
  for (const l of report.leftover) console.error(`LEFT ${l.key}: ${l.reason}`);
  if (report.failed.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}
