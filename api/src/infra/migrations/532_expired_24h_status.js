/**
 * #3864 — the 24-hour checkout expiry is `expired_24h` on both the Payment
 * Transaction and the Billing Event, as a persisted status.
 *
 * 1. `chk_payment_requests_status` (migration 477) admits `expired_24h`: the
 *    status `cancelPendingProductSet(…, { expire: true })` closes a checkout's
 *    pending attempts with. A page-token expiry (10 minutes, unopened link) and a
 *    provider-reported expiry stay `expired`; a member's or staff cancellation
 *    stays `cancelled` / `expired` as before.
 * 2. `chk_billing_events_status` (migration 524) admits `expired_24h`, which
 *    `persistedBillingEventStatus()` answers for an event with `expired_at` set
 *    (the expiry still stamps `cancelled_at` beside it).
 * 3. Backfill, conservatively:
 *    - every Billing Event with `expired_at` set takes `expired_24h`. The column
 *      has exactly one writer, the 24-hour expiry (#3307 stage 3), so no genuine
 *      cancellation is reclassified. This is the new rule's first branch, so no
 *      copy of the whole rule is needed here.
 *    - a Payment Transaction is moved from `expired` to `expired_24h` only where
 *      the Billing Event audit trail (#3571) records that the 24-hour expiry
 *      closed it: an `audit_logs` row of entity `billing_event` whose new values
 *      name that `payment_request_id` with `payment_status` `expired` and
 *      `system_source` `pending_expiry`. An `expired` attempt written before that
 *      audit existed cannot be told apart from a page-token expiry run in the
 *      same cleanup pass, so it stays `expired` (migration 477's reasoning).
 *
 * `down` moves the rows back (`expired_24h` → `expired` on attempts, the event's
 * status back to `cancelled`) before narrowing both CHECKs again.
 */
const PR_NEW = "status IN ('pending','completed','failed','expired','expired_24h','cancelled')";
const PR_OLD = "status IN ('pending','completed','failed','expired','cancelled')";
const BE_NEW = "status IS NULL OR status IN ('scheduled', 'pending', 'failed', 'paid', 'waived', 'cancelled', 'overdue', 'expired_24h')";
const BE_OLD = "status IS NULL OR status IN ('scheduled', 'pending', 'failed', 'paid', 'waived', 'cancelled', 'overdue')";

async function checkClause(knex, name) {
  const [rows] = await knex.raw(
    `SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ?`, [name]);
  return rows[0]?.CHECK_CLAUSE ?? null;
}

async function replaceCheck(knex, table, name, clause) {
  const existing = await checkClause(knex, name);
  // One statement, so the table is never without the constraint.
  await knex.raw(existing
    ? `ALTER TABLE ${table} DROP CHECK ${name}, ADD CONSTRAINT ${name} CHECK (${clause})`
    : `ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${clause})`);
}

exports.up = async (knex) => {
  if (!((await checkClause(knex, 'chk_payment_requests_status')) ?? '').includes('expired_24h')) {
    await replaceCheck(knex, 'payment_requests', 'chk_payment_requests_status', PR_NEW);
  }
  if (!((await checkClause(knex, 'chk_billing_events_status')) ?? '').includes('expired_24h')) {
    await replaceCheck(knex, 'billing_events', 'chk_billing_events_status', BE_NEW);
  }

  await knex.raw(
    `UPDATE billing_events SET status = 'expired_24h'
      WHERE expired_at IS NOT NULL AND (status IS NULL OR status <> 'expired_24h')`);

  await knex.raw(
    `UPDATE payment_requests pr
        JOIN billing_events be ON be.id = pr.billing_event_id AND be.expired_at IS NOT NULL
        SET pr.status = 'expired_24h'
      WHERE pr.status = 'expired'
        AND EXISTS (
          SELECT 1 FROM audit_logs al
           WHERE al.entity_type = 'billing_event'
             AND al.gym_id = pr.gym_id
             AND JSON_CONTAINS(al.new_values, JSON_OBJECT(
               'billing_event_id', be.id, 'payment_request_id', pr.id,
               'payment_status', 'expired', 'system_source', 'pending_expiry')))`);
};

exports.down = async (knex) => {
  await knex.raw("UPDATE payment_requests SET status = 'expired' WHERE status = 'expired_24h'");
  await knex.raw("UPDATE billing_events SET status = 'cancelled' WHERE status = 'expired_24h'");
  if (await checkClause(knex, 'chk_payment_requests_status')) {
    await replaceCheck(knex, 'payment_requests', 'chk_payment_requests_status', PR_OLD);
  }
  if (await checkClause(knex, 'chk_billing_events_status')) {
    await replaceCheck(knex, 'billing_events', 'chk_billing_events_status', BE_OLD);
  }
};
