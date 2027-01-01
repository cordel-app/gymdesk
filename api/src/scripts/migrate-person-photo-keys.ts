/**
 * #4782 — moves the stored photos of Members and Staff from addresses of an earlier format
 * to the current one: `<id>-<initials>-<uuid>` for a Member, `<id>-<random token>` for Staff.
 *
 *   npm run photos:migrate-keys -- [--execute] [--delete-orphans] [--gym=<gym_id>] [--no-keys]
 *
 * `deploy.yml` runs it with `--execute --no-keys` after every API deploy (#4842), so the stored
 * photos move with no manual step. `--no-keys` leaves object keys and error texts out of the
 * output, because an old key carries the person's full name and the workflow's log is public.
 *
 * A dry run unless `--execute`. Safe to run again: a photo already on a current address is
 * left alone, a failed copy or row update leaves the row on its old photo, the copies an
 * interrupted run left are used by the next one, and an old object is deleted only after its
 * copy was compared with it and its row points at the copy. It also lists the objects in the photo
 * folders that no row points at and that are more than a day old (a delete that failed);
 * `--execute --delete-orphans` removes them. Do not use that flag on a bucket another
 * environment shares. Only one `--execute` run works at a time; another one started meanwhile
 * ends without doing anything. The exit code is non-zero when a photo
 * could not be moved or its old object could not be deleted.
 *
 * A script and not a Knex migration: it reads and writes the bucket. Against a deployed bucket
 * it runs from the VPS as `node dist/scripts/migrate-person-photo-keys.js`; `import
 * 'dotenv/config'` comes first for the reason `import-free-exercise-db.ts` documents.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { getMissingStorageConfigKeys, isStorageConfigured } from '../infra/storage';
import { migratePersonPhotoKeys, type PersonPhotoKeyMigrationReport } from '../api/person-photo-key-migration';

export const LOCK_NAME = 'photos:migrate-keys';

/** What the run prints at its end. Without `keys`, people are named by id only. */
export function reportLines(
  report: PersonPhotoKeyMigrationReport, options: { execute: boolean; keys: boolean },
): { out: string[]; err: string[] } {
  const detail = (text: string) => (options.keys ? `: ${text}` : '');
  return {
    out: [
      `${options.execute ? 'Migrated' : 'Dry run —'} ${report.photos} photos: ${report.planned} to move, ${report.moved} moved, `
      + `${report.unchanged} already current, ${report.skipped} not ours, ${report.changed} changed meanwhile, `
      + `${report.failed.length} failed, ${report.ambiguous.length} ambiguous, ${report.leftover.length} objects left, `
      + `${report.orphans.length} orphans (${report.orphansDeleted} deleted).`,
      ...(options.keys ? report.orphans.map((key) => `ORPHAN ${key}`) : []),
    ],
    err: [
      ...report.failed.map((f) => `FAILED (${f.step}) ${f.entity} ${f.id}${detail(f.error)}`),
      ...report.ambiguous.map((a) => `AMBIGUOUS ${a.entity} ${a.id}: another record points at the same photo`),
      ...(options.keys ? report.leftover.map((l) => `LEFT ${l.key}: ${l.reason}`) : []),
    ],
  };
}

export async function main(args: string[]): Promise<void> {
  const execute = args.includes('--execute');
  const deleteOrphans = args.includes('--delete-orphans');
  const keys = !args.includes('--no-keys');
  const gymArg = args.find((a) => a.startsWith('--gym='));
  const unknown = args.filter((a) => !['--execute', '--delete-orphans', '--no-keys', gymArg].includes(a));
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
  const migrate = async () => {
    const report = await migratePersonPhotoKeys({
      execute, deleteOrphans, gymId: gymArg?.slice('--gym='.length), log: (line) => console.log(line),
    });
    const lines = reportLines(report, { execute, keys });
    lines.out.forEach((line) => console.log(line));
    lines.err.forEach((line) => console.error(line));
    if (report.failed.length + report.ambiguous.length + report.leftover.length > 0) process.exitCode = 1;
  };
  try {
    if (!execute) await migrate();
    // Two runs at once could take up each other's copies, and one that then fails discards them.
    else if (!await db.withNamedLock(LOCK_NAME, 0, migrate)) {
      console.log('Another run is moving the photos; nothing was done.');
    }
  } catch (err: any) {
    console.error(keys ? err : `The run stopped: ${err?.name ?? 'Error'}${err?.code ? ` (${err.code})` : ''}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).finally(() => db.end());
}
