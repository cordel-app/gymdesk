/**
 * #4498: the calendar event cleanup job (`calendar_event_cleanup`) persists an
 * ended event's execution status and hard-deletes events that ended more than
 * two years ago. Three schema changes make that safe. Re-entrant.
 *
 * 1. `calendar_events.status` accepts `not_used` — the job's verdict on an
 *    ended `scheduled` event with no `booked`/`pre_booked` booking. The CHECK
 *    is rebuilt with the new value (`chk_calendar_events_status`, migration 082);
 *    `draft`, `scheduled`, `completed` and `cancelled` keep their meaning.
 *
 * 2. `professional_service_consumptions.calendar_event_booking_id` becomes
 *    NULLable and its FK `ON DELETE SET NULL` (was `CASCADE`). A consumption is
 *    the spend ledger every Professional Service balance counts (#1189 stage 3);
 *    a cascade from a purged booking would silently hand the member back a
 *    session they spent. The row survives the purge with its `calendar_event_id`
 *    kept as history, exactly as `class_package_transactions` already keeps its
 *    ledger (`SET NULL`). The UNIQUE key allows many NULLs.
 *
 * 3. An index on `calendar_events.ends_at` for the two-year purge, whose only
 *    predicate is `ends_at < cutoff` (every other index leads with `gym_id`,
 *    `status` or a resource).
 */
const EVENTS = 'calendar_events';
const STATUS_CHECK = 'chk_calendar_events_status';
const NEW_STATUSES = "('draft','scheduled','not_used','completed','cancelled')";
const OLD_STATUSES = "('draft','scheduled','completed','cancelled')";

const PSC = 'professional_service_consumptions';
const PSC_FK = 'fk_psc_booking';

const ENDS_INDEX = 'calendar_events_ends_at_idx';

async function hasConstraint(knex, table, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [table, name],
  );
  return rows.length > 0;
}

async function checkClause(knex) {
  const [rows] = await knex.raw(
    `SELECT CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ? LIMIT 1`,
    [STATUS_CHECK],
  );
  return rows[0]?.clause ?? null;
}

async function fkDeleteRule(knex) {
  const [rows] = await knex.raw(
    `SELECT DELETE_RULE AS rule FROM information_schema.REFERENTIAL_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [PSC, PSC_FK],
  );
  return rows[0]?.rule ?? null;
}

async function hasIndex(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [EVENTS, ENDS_INDEX],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  const clause = await checkClause(knex);
  if (!clause || !clause.includes('not_used')) {
    if (clause) await knex.raw(`ALTER TABLE ${EVENTS} DROP CHECK ${STATUS_CHECK}`);
    await knex.raw(`ALTER TABLE ${EVENTS} ADD CONSTRAINT ${STATUS_CHECK} CHECK (status IN ${NEW_STATUSES})`);
  }

  if ((await fkDeleteRule(knex)) !== 'SET NULL') {
    if (await hasConstraint(knex, PSC, PSC_FK)) {
      await knex.raw(`ALTER TABLE ${PSC} DROP FOREIGN KEY ${PSC_FK}`);
    }
    await knex.raw(`ALTER TABLE ${PSC} MODIFY calendar_event_booking_id INT UNSIGNED NULL`);
    await knex.raw(
      `ALTER TABLE ${PSC} ADD CONSTRAINT ${PSC_FK} FOREIGN KEY (calendar_event_booking_id)
         REFERENCES calendar_event_bookings (id) ON DELETE SET NULL`,
    );
  }

  if (!(await hasIndex(knex))) {
    await knex.raw(`CREATE INDEX ${ENDS_INDEX} ON ${EVENTS} (ends_at)`);
  }
};

exports.down = async (knex) => {
  if (await hasIndex(knex)) await knex.raw(`DROP INDEX ${ENDS_INDEX} ON ${EVENTS}`);

  if ((await fkDeleteRule(knex)) !== 'CASCADE') {
    // A ledger row whose booking was purged has nothing to point back at; the
    // old NOT NULL column cannot hold it, so the rollback refuses — before any
    // DDL, so a refusal leaves the FK in place — rather than deleting spends.
    const [orphans] = await knex.raw(`SELECT COUNT(*) AS n FROM ${PSC} WHERE calendar_event_booking_id IS NULL`);
    if (Number(orphans[0].n) > 0) {
      throw new Error(`${PSC} holds ${orphans[0].n} spend(s) of purged bookings; cannot restore NOT NULL`);
    }
    if (await hasConstraint(knex, PSC, PSC_FK)) {
      await knex.raw(`ALTER TABLE ${PSC} DROP FOREIGN KEY ${PSC_FK}`);
    }
    await knex.raw(`ALTER TABLE ${PSC} MODIFY calendar_event_booking_id INT UNSIGNED NOT NULL`);
    await knex.raw(
      `ALTER TABLE ${PSC} ADD CONSTRAINT ${PSC_FK} FOREIGN KEY (calendar_event_booking_id)
         REFERENCES calendar_event_bookings (id) ON DELETE CASCADE`,
    );
  }

  const clause = await checkClause(knex);
  if (clause && clause.includes('not_used')) {
    await knex.raw(`UPDATE ${EVENTS} SET status = 'scheduled' WHERE status = 'not_used'`);
    await knex.raw(`ALTER TABLE ${EVENTS} DROP CHECK ${STATUS_CHECK}`);
    await knex.raw(`ALTER TABLE ${EVENTS} ADD CONSTRAINT ${STATUS_CHECK} CHECK (status IN ${OLD_STATUSES})`);
  }
};
