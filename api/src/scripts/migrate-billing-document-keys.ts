/**
 * #4830 — renames every stored billing PDF to the current convention and moves
 * the Refund Receipts from `refund_receipts/` into `receipts/`.
 *
 *   npm run billing-documents:migrate-keys -- [--execute] [--gym=<gym_id>]
 *
 * A dry run unless `--execute`. No document is regenerated and no number
 * changes. Safe to run again after any failure, and with the API running: every
 * PDF is copied, compared, re-pointed and read back before its old object is
 * deleted (`api/billing-document-key-migration.ts`). What the records cannot
 * decide is listed as AMBIGUOUS and left as it is. The exit code is non-zero
 * when something failed, is ambiguous or remains under `refund_receipts/`.
 *
 * A script and not a Knex migration: it reads and writes the bucket. Against a
 * deployed bucket it runs from the VPS as
 * `node dist/scripts/migrate-billing-document-keys.js`.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { getMissingPrivateStorageConfigKeys, isPrivateStorageConfigured } from '../infra/private-storage';
import { migrateBillingDocumentKeys } from '../api/billing-document-key-migration';

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const gymArg = args.find((a) => a.startsWith('--gym='));
  const unknown = args.filter((a) => a !== '--execute' && a !== gymArg);
  if (unknown.length > 0 || gymArg === '--gym=') {
    console.error(`Unknown or incomplete argument: ${unknown.join(' ') || gymArg}`);
    process.exitCode = 1;
    return;
  }
  if (!isPrivateStorageConfigured()) {
    console.error(`Private storage is not configured (missing: ${getMissingPrivateStorageConfigKeys().join(', ')}).`);
    process.exitCode = 1;
    return;
  }
  const r = await migrateBillingDocumentKeys({
    execute, gymId: gymArg?.slice('--gym='.length), log: (line) => console.log(line),
  });
  console.log(
    `${execute ? 'Migrated' : 'Dry run —'} ${r.documents} documents: ${r.planned} to move, ${r.moved} moved, `
    + `${r.unchanged} already named, ${r.adopted} adopted, ${r.oldCopies} old copies, ${r.changed} changed meanwhile, `
    + `${r.failed.length} failed, ${r.ambiguous.length} ambiguous, `
    + `${r.remainingInRefundReceipts.length} left under refund_receipts/.`);
  for (const f of r.failed) console.error(`FAILED ${f.key}: ${f.error}`);
  for (const a of r.ambiguous) console.error(`AMBIGUOUS ${a.key}: ${a.reason}`);
  if (execute) for (const key of r.remainingInRefundReceipts) console.error(`REMAINS ${key}`);
  if (r.failed.length > 0 || r.ambiguous.length > 0 || (execute && r.remainingInRefundReceipts.length > 0)) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}
