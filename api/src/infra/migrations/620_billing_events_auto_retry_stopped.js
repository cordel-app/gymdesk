/**
 * #4906 — keep the automatic retries stopped on events the previous rule had already given up on.
 *
 * Until #4906 the billing run stopped after provider attempts on two distinct UTC days, whoever made
 * them. The new schedule makes six retries counted from the run's own attempts, so without a mark
 * every such event would start being charged again on the first run after the deploy, however old it
 * is. The backfill stamps `auto_retry_stopped_at` on them and the run never charges a stamped event.
 * Staff collect it with Retry, Pay now or a manual payment, as before.
 *
 * Matched: a due obligation of the run (`charge_created` or `failed_billing`: a rejection that
 * arrives by webhook does not retype the event), not cancelled, with attempts on two or more days.
 * The stored status is not read, since the run re-derives it. An event not due yet is left to the
 * new schedule: the run had not given up on it.
 *
 * No writer sets the column afterwards: under the new schedule, exhaustion is read off the attempts.
 * The ALTER commits on its own, so the backfill is not conditional on it: a run that failed between
 * the two is completed by the next one. It only fills NULL. The ids are read without locks and
 * updated by primary key, so live payments are not blocked.
 *
 * `down` loses the stamps, and the API of #4906 reads the column by name: roll the API back first.
 * The previous rule recomputes from the attempts and needs no column.
 */
const BATCH = 500;

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'auto_retry_stopped_at'))) {
    await knex.raw('ALTER TABLE billing_events ADD COLUMN auto_retry_stopped_at DATETIME NULL, ALGORITHM=INSTANT');
  }
  const [rows] = await knex.raw(`
    SELECT be.id
      FROM billing_events be
      JOIN payment_requests pr ON pr.billing_event_id = be.id AND pr.method = 'provider'
     WHERE be.event_type IN ('charge_created', 'failed_billing')
       AND be.billing_date <= UTC_DATE()
       AND be.cancelled_at IS NULL
       AND be.auto_retry_stopped_at IS NULL
     GROUP BY be.id
    HAVING COUNT(DISTINCT DATE(pr.created_at)) >= 2`);
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += BATCH) {
    await knex('billing_events').whereIn('id', ids.slice(i, i + BATCH)).whereNull('auto_retry_stopped_at')
      .update({ auto_retry_stopped_at: knex.raw('UTC_TIMESTAMP()') });
  }
  if (ids.length > 0) console.log(`#4906: automatic retries stay stopped on ${ids.length} billing event(s)`);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'auto_retry_stopped_at'))) return;
  await knex.raw('ALTER TABLE billing_events DROP COLUMN auto_retry_stopped_at');
};
