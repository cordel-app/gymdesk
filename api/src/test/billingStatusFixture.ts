/**
 * #3816 stage 3 — keeps the persisted status of the Billing Events a **test**
 * writes by hand in step, as the production writers do.
 *
 * Since stage 3 the Billing Events list and detail, the Members App ledger and a
 * purchase's events show `billing_events.status`. Every production write of a
 * column that status reads re-derives it in its own transaction
 * (`billing-event-persisted-status.unit.test.ts` is the gate), but about seventy
 * fixtures spell `INSERT INTO billing_events` / `payment_requests` or `UPDATE …`
 * straight on the pool and would leave the column NULL or stale.
 *
 * Installed once by `setup.ts`, this wraps `db.query`: after a write statement on
 * `billing_events`, `payment_requests` or `product_sets` **called from a test
 * file** (its caller's frame is under `src/test/`), it re-derives every drifted
 * row through the production sync. A call from production code (a route reached
 * through supertest, a writer under `src/api`) is never touched, so a production
 * path that forgot its sync still fails its tests. A fixture that writes the
 * `status` column itself (to prove the drift report, or a reader's tolerance) is
 * left exactly as written.
 */
import { db } from '../infra/db';
import { findBillingEventStatusDrift, syncBillingEventStatuses } from '../api/billing-event-persisted-status';

const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const TABLES = /\b(billing_events|payment_requests|product_sets)\b/i;

let installed = false;

function calledFromTest(): boolean {
  const frames = (new Error().stack ?? '').split('\n').slice(1);
  // The first frame outside this module and `infra/db` is the caller of `db.query`.
  const caller = frames.find((f) => !f.includes('billingStatusFixture') && !/infra[\\/]db\./.test(f));
  return caller != null && /[\\/]src[\\/]test[\\/]/.test(caller);
}

function writesStatusItself(sql: string): boolean {
  const update = /^\s*UPDATE\s+billing_events\b[\s\S]*?\bSET\b([\s\S]*?)(\bWHERE\b|$)/i.exec(sql);
  if (update) return /(^|,)\s*(\w+\.)?status\s*=/i.test(update[1]);
  const insert = /^\s*INSERT\s+INTO\s+billing_events\s*\(([^)]*)\)/i.exec(sql);
  if (insert) return /(^|,)\s*status\s*(,|$)/i.test(insert[1]);
  return false;
}

export function installBillingStatusFixture(): void {
  if (installed) return;
  installed = true;
  const original = db.query.bind(db);
  (db as any).query = async (sql: string, params: any[] = []) => {
    // The caller is read before awaiting: after an `await` the synchronous frames are gone.
    const sync = WRITE.test(sql) && TABLES.test(sql) && !writesStatusItself(sql) && calledFromTest();
    const result = await original(sql, params);
    if (sync) {
      const drift = await findBillingEventStatusDrift(db, null, 10_000);
      if (drift.length > 0) await syncBillingEventStatuses(db, drift.map((d) => d.id));
    }
    return result;
  };
}
