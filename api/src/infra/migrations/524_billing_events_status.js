/**
 * #3816 stage 1 — the persisted status of a Billing Event.
 *
 * `billing_events.status` (VARCHAR(20), nullable) is the Billing Event's own
 * functional state: `scheduled`, `pending`, `failed`, `paid`, `waived`,
 * `cancelled` or `overdue` (`chk_billing_events_status`, mirroring
 * `PERSISTED_BILLING_EVENT_STATUSES` in `domain/billingEventPersistedStatus.ts`).
 * NULL is a row that records no obligation (an `adjustment`, a retired
 * `status_changed`, a `card_verification` with no attempt).
 *
 * The backfill applies the rule of that module once, in SQL. The expression
 * below is a **copy** of `persistedBillingEventStatusSql()` (a migration never
 * imports application code); `billing-event-persisted-status.unit.test.ts`
 * fails the build if the two drift. Every writer keeps the column in step from
 * here on (`syncBillingEventStatuses()`); nothing reads it until a later stage,
 * and `is_scheduled` stays.
 *
 * Adding a CHECK rebuilds the table (ALGORITHM=COPY); `billing_events` is a
 * ledger of modest size in every environment today.
 */
const STATUS_SQL = `(CASE
    WHEN be.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN ((SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) = 'completed' AND (SELECT pr_s.method FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) = 'waive') OR be.event_type = 'waived_billing' THEN 'waived'
    WHEN (SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) = 'completed' THEN 'paid'
    WHEN (SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) = 'pending' THEN 'pending'
    WHEN be.is_scheduled = 1 THEN IF(be.overdue_at IS NOT NULL, 'overdue', 'scheduled')
    WHEN (SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) IN ('failed', 'expired', 'cancelled') OR be.event_type = 'failed_billing'
      THEN IF(be.overdue_at IS NOT NULL, 'overdue', 'failed')
    WHEN (SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) IS NULL AND be.event_type = 'payment_recorded'
      AND (SELECT ps_s.status FROM product_sets ps_s WHERE ps_s.id = be.product_set_id) = 'pending_payment'
      THEN 'pending'
    WHEN (SELECT pr_s.status FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = be.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1) IS NULL AND be.event_type IN ('payment_recorded', 'recurring_payment', 'product_purchase') THEN 'paid'
    ELSE NULL
  END)`;

exports.STATUS_SQL = STATUS_SQL;

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'status'))) {
    await knex.raw('ALTER TABLE billing_events ADD COLUMN status VARCHAR(20) NULL');
  }
  await knex.raw(`UPDATE billing_events be SET be.status = ${STATUS_SQL}`);
  const [checks] = await knex.raw(
    `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billing_events' AND CONSTRAINT_NAME = 'chk_billing_events_status'`);
  if (checks.length === 0) {
    await knex.raw(`ALTER TABLE billing_events ADD CONSTRAINT chk_billing_events_status
      CHECK (status IS NULL OR status IN ('scheduled', 'pending', 'failed', 'paid', 'waived', 'cancelled', 'overdue'))`);
  }
};

exports.down = async (knex) => {
  const [checks] = await knex.raw(
    `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billing_events' AND CONSTRAINT_NAME = 'chk_billing_events_status'`);
  if (checks.length > 0) await knex.raw('ALTER TABLE billing_events DROP CHECK chk_billing_events_status');
  if (await knex.schema.hasColumn('billing_events', 'status')) {
    await knex.raw('ALTER TABLE billing_events DROP COLUMN status');
  }
};
