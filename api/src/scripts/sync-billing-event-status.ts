/**
 * #3816 stage 1: reports, and with `--execute` repairs, Billing Events whose
 * persisted `billing_events.status` disagrees with the rule
 * (`domain/billingEventPersistedStatus.ts`).
 *
 *   npm run billing-events:sync-status                       dry run, every gym
 *   npm run billing-events:sync-status -- <gymId>            dry run, one gym
 *   npm run billing-events:sync-status -- [<gymId>] --execute  re-derive the drifted rows
 *
 * Nothing reads the column in stage 1, so a drift is a missed writer, never a
 * wrong answer; exit code 1 while drift remains after the run. Against a
 * deployed database it runs from the VPS as the compiled
 * `node dist/scripts/sync-billing-event-status.js`.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { findBillingEventStatusDrift, syncBillingEventStatuses } from '../api/billing-event-persisted-status';

async function main(): Promise<number> {
  const execute = process.argv.includes('--execute');
  const gymId = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? null;
  let drift = await findBillingEventStatusDrift(db, gymId, 10_000);
  for (const d of drift.slice(0, 50)) console.log(`DIFF event ${d.id}: stored ${d.stored ?? 'NULL'}, expected ${d.expected ?? 'NULL'}`);
  if (drift.length > 50) console.log(`... ${drift.length - 50} more`);
  if (execute && drift.length > 0) {
    for (let i = 0; i < drift.length; i += 500) {
      await syncBillingEventStatuses(db, drift.slice(i, i + 500).map((d) => d.id));
    }
    drift = await findBillingEventStatusDrift(db, gymId, 10_000);
    console.log(`Re-derived; ${drift.length} still drifting.`);
  }
  console.log(drift.length === 0 ? 'Clean: every stored status matches the rule.' : `${drift.length} event(s) drift.`);
  return drift.length === 0 ? 0 : 1;
}

if (require.main === module) {
  main()
    .then(async (code) => { await db.end(); process.exit(code); })
    .catch(async (err) => { console.error(err); await db.end(); process.exit(2); });
}
