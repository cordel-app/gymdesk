/**
 * #3865 — the 24-hour checkout expiry is driven by the Billing Event's own
 * deadline, `billing_events.expires_at`, and no longer by the Product Set's
 * pending clock (#3307 stage 3) or a payment request's.
 *
 * 1. `billing_events.expires_at` (DATETIME, UTC, NULL = the event is no
 *    hosted checkout and never expires this way: scheduled obligations, the
 *    staff ledger rows, a staff token charge). Written only by
 *    `api/checkout-expiry.ts`: `created_at + 24 h` when a checkout event is
 *    created, then `payment_requests.created_at + 24 h` whenever an attempt is
 *    created on it (`recordPaymentAttempt()`, same transaction). There is no
 *    `payment_requests.expires_at`; `page_token_expires` is unchanged.
 * 2. An index on `(expires_at)` for the cleanup's selection of due events.
 * 3. Backfill, only for open checkouts whose deadline can be derived:
 *    - the initial (`payment_recorded`) event of a `pending_payment` Product
 *      Set: the later of the set's own 24-hour clock (`pending_at`, else
 *      `last_activity_at`, the deadline the old pass compared against) and the
 *      event's latest attempt, + 24 h. Taking the later never expires a
 *      checkout earlier than the old rule would have.
 *    - a standalone `product_purchase` event still linked to a one-time
 *      purchase in `pending_payment`: its latest attempt (else the event's own
 *      creation) + 24 h.
 *    Any other row keeps NULL: a settled, cancelled or recurring event has no
 *    checkout to expire, and a pending purchase with no Billing Event (written
 *    before #2126 stage 5a) keeps the request-keyed `cancelAbandonedPurchases()`
 *    path, which still applies to events with no deadline.
 *
 * `down` drops the index and the column.
 */
async function hasColumn(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billing_events' AND COLUMN_NAME = 'expires_at'`);
  return rows.length > 0;
}

async function hasIndex(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billing_events' AND INDEX_NAME = 'idx_billing_events_expires_at'`);
  return rows.length > 0;
}

exports.up = async (knex) => {
  if (!(await hasColumn(knex))) {
    await knex.raw('ALTER TABLE billing_events ADD COLUMN expires_at DATETIME NULL');
  }
  if (!(await hasIndex(knex))) {
    await knex.raw('ALTER TABLE billing_events ADD INDEX idx_billing_events_expires_at (expires_at)');
  }

  await knex.raw(
    `UPDATE billing_events be
       JOIN product_sets ps ON ps.id = be.product_set_id AND ps.gym_id = be.gym_id
        SET be.expires_at = GREATEST(
              COALESCE(ps.pending_at, ps.last_activity_at, be.created_at),
              COALESCE((SELECT MAX(pr.created_at) FROM payment_requests pr
                         WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment'), be.created_at)
            ) + INTERVAL 24 HOUR
      WHERE be.expires_at IS NULL AND be.cancelled_at IS NULL
        AND be.event_type = 'payment_recorded' AND ps.status = 'pending_payment'
        AND NOT EXISTS (SELECT 1 FROM payment_requests prc
                         WHERE prc.billing_event_id = be.id AND prc.status = 'completed')`);

  await knex.raw(
    `UPDATE billing_events be
        SET be.expires_at = COALESCE(
              (SELECT MAX(pr.created_at) FROM payment_requests pr
                WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment'),
              be.created_at) + INTERVAL 24 HOUR
      WHERE be.expires_at IS NULL AND be.cancelled_at IS NULL
        AND be.event_type = 'product_purchase' AND be.product_set_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_requests prc
                         WHERE prc.billing_event_id = be.id AND prc.status = 'completed')
        AND (EXISTS (SELECT 1 FROM billing_event_oneoff_snapshots j
                       JOIN product_oneoff_snapshots s ON s.id = j.product_oneoff_snapshot_id
                      WHERE j.billing_event_id = be.id AND s.status = 'pending_payment')
          OR EXISTS (SELECT 1 FROM billing_event_session_snapshots j
                       JOIN product_session_snapshots s ON s.id = j.product_session_snapshot_id
                      WHERE j.billing_event_id = be.id AND s.status = 'pending_payment'))`);
};

exports.down = async (knex) => {
  if (await hasIndex(knex)) await knex.raw('ALTER TABLE billing_events DROP INDEX idx_billing_events_expires_at');
  if (await hasColumn(knex)) await knex.raw('ALTER TABLE billing_events DROP COLUMN expires_at');
};
