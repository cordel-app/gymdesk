/**
 * #4784 — encrypt the document numbers and notes of Members and Staff stored before
 * `PERSONAL_DATA_ENCRYPTION_KEY` existed, and their copies in the audit log.
 *
 *   npm run personal-data:encrypt              # dry run (default): prints counts only
 *   npm run personal-data:encrypt -- --execute # write
 *
 * On a VPS, from the deployed image: `node dist/scripts/encrypt-personal-data.js`. Safe to run
 * again; it never prints a value.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { encryptStoredPersonalData } from '../api/personal-data-backfill';

async function main() {
  const execute = process.argv.includes('--execute');
  const r = await encryptStoredPersonalData({ execute });
  console.log(`${execute ? 'Encrypted' : 'Dry run, would encrypt'}: ${r.plain} values. Already encrypted: ${r.alreadyEncrypted}`
    + ` (${r.unreadable} of them cannot be decrypted with this key). Audit entries ${execute ? 'rewritten' : 'to rewrite'}: ${r.auditEntries}.`);
  await db.end();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await db.end().catch(() => {});
  process.exit(1);
});
