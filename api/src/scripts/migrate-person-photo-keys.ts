/**
 * #4782 — moves the stored photos of Members and Staff from addresses of an earlier format
 * to the current one: `<id>-<initials>-<uuid>` for a Member, `<id>-<random token>` for Staff.
 *
 *   npm run photos:migrate-keys -- [--execute] [--delete-orphans] [--gym=<gym_id>]
 *
 * A dry run unless `--execute`. Safe to run again: a photo already on a current address is
 * left alone, a failed copy or row update leaves the row on its old photo, the copies an
 * interrupted run left are used by the next one, and an old object is deleted only after its
 * copy was compared with it and its row points at the copy. It also lists the objects in the photo
 * folders that no row points at and that are more than a day old (a delete that failed);
 * `--execute --delete-orphans` removes them. Do not use that flag on a bucket another
 * environment shares. The exit code is non-zero when a photo could not be moved.
 *
 * A script and not a Knex migration: it reads and writes the bucket. Against a deployed bucket
 * it runs from the VPS as `node dist/scripts/migrate-person-photo-keys.js`; `import
 * 'dotenv/config'` comes first for the reason `import-free-exercise-db.ts` documents.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { getMissingStorageConfigKeys, isStorageConfigured } from '../infra/storage';
import { migratePersonPhotoKeys } from '../api/person-photo-key-migration';

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const deleteOrphans = args.includes('--delete-orphans');
  const gymArg = args.find((a) => a.startsWith('--gym='));
  const unknown = args.filter((a) => a !== '--execute' && a !== '--delete-orphans' && a !== gymArg);
  if (unknown.length > 0 || gymArg === '--gym=') {
    console.error(`Unknown or incomplete argument: ${unknown.join(' ') || gymArg}`);
    process.exitCode = 1;
    return;
  }
  if (!isStorageConfigured()) {
    console.error(`Cloudflare storage is not configured (missing: ${getMissingStorageConfigKeys().join(', ')}).`);
    process.exitCode = 1;
    return;
  }
  const report = await migratePersonPhotoKeys({
    execute, deleteOrphans, gymId: gymArg?.slice('--gym='.length), log: (line) => console.log(line),
  });
  console.log(
    `${execute ? 'Migrated' : 'Dry run —'} ${report.photos} photos: ${report.planned} to move, ${report.moved} moved, `
    + `${report.unchanged} already current, ${report.skipped} not ours, ${report.changed} changed meanwhile, `
    + `${report.failed.length} failed, ${report.ambiguous.length} ambiguous, ${report.leftover.length} objects left, `
    + `${report.orphans.length} orphans (${report.orphansDeleted} deleted).`,
  );
  for (const f of report.failed) console.error(`FAILED (${f.step}) ${f.entity} ${f.id}: ${f.error}`);
  for (const a of report.ambiguous) console.error(`AMBIGUOUS ${a.entity} ${a.id}: another record points at the same photo`);
  for (const l of report.leftover) console.error(`LEFT ${l.key}: ${l.reason}`);
  for (const key of report.orphans) console.log(`ORPHAN ${key}`);
  if (report.failed.length + report.ambiguous.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}
