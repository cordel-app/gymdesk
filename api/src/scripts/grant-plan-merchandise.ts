/**
 * #4206 stage 3 — create the Merchandise delivery grants of the plans that were already running
 * before plan grants existed (migration 558).
 *
 *   npm run merchandise:grant-plans                 # dry run (default)
 *   npm run merchandise:grant-plans -- --execute    # write
 *
 * Runs the very function an activation runs (`grantPlanMerchandise()`) for every Active Product Set.
 * Every grant starts Pending with no history. Repeatable: a second run grants nothing.
 */
import 'dotenv/config';
import { db } from '../infra/db';
import { backfillPlanMerchandiseGrants } from '../api/plan-merchandise-grants';

async function main() {
  const execute = process.argv.includes('--execute');
  const res = await backfillPlanMerchandiseGrants({ execute, log: (line) => console.log(line) });
  console.log(`\n${execute ? 'Executed' : 'Dry run'}: ${res.sets} active product sets, ${res.granted} grant(s).`);
  await db.end();
}

main().catch(async (err) => { console.error(err); await db.end().catch(() => {}); process.exit(1); });
