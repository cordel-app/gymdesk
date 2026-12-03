/**
 * #3816 stage 6 — drop `billing_events.is_scheduled`.
 *
 * Stages 1–5 made `billing_events.status` the Billing Event's persisted state and
 * moved every reader onto it. The flag stayed only as one input of the status
 * rule ("a persisted obligation the run has not attempted yet"), and that fact is
 * the row itself: a `charge_created` obligation with a `billing_date` (a manual
 * `charge_created` appended by staff has none) and no `billing_run` attempt (`onScheduleSql()` in `domain/billingEventPersistedStatus.ts`;
 * `ON_SCHEDULE_SQL` below is a copy, which `billing-event-persisted-status.unit.test.ts`
 * keeps in step). Every writer that cleared the flag also retyped the event or
 * gave it a run attempt, so the two are the same fact stored twice.
 *
 * Ambiguous rows are handled explicitly: before dropping anything the migration
 * compares the flag with the expression on every row that is not cancelled (a
 * cancelled row is `cancelled` whatever the flag said) and **refuses to run**
 * when any disagrees, naming the ids, rather than guessing which of the two was
 * right. Nothing is rewritten: the persisted statuses already hold the answer.
 *
 * `down` re-adds the column (outside the index) and sets it from the same
 * expression on non-cancelled rows; a cancelled row comes back 0 — the status
 * says `cancelled` whatever it held.
 *
 * The old image still names `is_scheduled` until it restarts, so requests and a
 * job that land between this migration and the restart fail; deploy away from
 * the scheduled billing jobs.
 *
 * MySQL removes the column from `billing_events_product_set_index`
 * (product_set_id, is_scheduled, billing_date) by itself; the index stays on the
 * two remaining columns.
 */
const ON_SCHEDULE_SQL = `(be.event_type = 'charge_created' AND be.billing_date IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM payment_requests pr_o
                     WHERE pr_o.billing_event_id = be.id AND pr_o.source = 'billing_run'))`;

exports.ON_SCHEDULE_SQL = ON_SCHEDULE_SQL;

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'is_scheduled'))) return;
  const [rows] = await knex.raw(
    `SELECT be.id FROM billing_events be
      WHERE be.cancelled_at IS NULL
        AND (be.is_scheduled = 1) <> (${ON_SCHEDULE_SQL})
      ORDER BY be.id LIMIT 50`);
  if (rows.length > 0) {
    throw new Error(
      `migration 531: ${rows.length === 50 ? 'at least 50' : rows.length} Billing Event(s) whose is_scheduled flag `
      + `disagrees with the on-schedule rule (ids ${rows.map((r) => r.id).join(', ')}); `
      + 'resolve them by hand before dropping the column (#3816 stage 6).');
  }
  await knex.raw('ALTER TABLE billing_events DROP COLUMN is_scheduled');
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('billing_events', 'is_scheduled')) return;
  await knex.raw('ALTER TABLE billing_events ADD COLUMN is_scheduled TINYINT(1) NOT NULL DEFAULT 0 AFTER billing_date');
  await knex.raw(`UPDATE billing_events be SET be.is_scheduled = 1
    WHERE be.cancelled_at IS NULL AND ${ON_SCHEDULE_SQL}`);
};
