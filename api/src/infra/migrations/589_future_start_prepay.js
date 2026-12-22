/**
 * #4696 — a plan or Product that starts in the future is charged on its own date, not by today's
 * Initial Payment, unless staff choose to Pre-pay it.
 *
 * - `initial_payment_prepayments`: one row per line of a cart staff chose to pre-pay, keyed exactly like
 *   `initial_payment_waivers` (474). It is the *choice* only: undoing it deletes the row, and nothing is
 *   prepaid until the initial payment is collected.
 * - `billing_event_lines.covers_*`: on an **initial event's** line, the future obligation it settles —
 *   `covers_as` (`prepaid`: its amount was collected early; `waived`: it was given up), its
 *   billing date and the line's identity on that date (an item bills at most once per date).
 * - `billing_event_lines.prepaid_*`: on the **scheduled event's** line that prepayment settles — the
 *   initial line that paid it, the date the money was collected and the amount not charged again.
 * - `billing_events.defers_future_start`: 1 on an initial event written under this rule, so a first cycle
 *   after its date is still owed. An older initial event (0) already collected it: nothing is backfilled.
 * - `payment_requests.method` gains `prepaid`: the 0.00 completed attempt that settles a scheduled event
 *   whose every line was prepaid.
 *
 * Rolling back forgets a prepayment whose scheduled event does not exist yet, so it would be charged
 * again: list the unconsumed `covers_as = 'prepaid'` lines first.
 *
 * Cost: the CHECKs and foreign keys rebuild `billing_event_lines` and `payment_requests`
 * (ALGORITHM=COPY, LOCK=SHARED), as 247/271/474 did.
 */
const CHOICES = 'initial_payment_prepayments';
const METHOD_CHECK = 'chk_payment_requests_method';
const LINE_COLUMNS = [
  ['covers_as', 'VARCHAR(16) NULL'],
  ['covers_date', 'DATE NULL'],
  ['covers_key', 'VARCHAR(120) NULL'],
  ['prepaid_by_line_id', 'INT UNSIGNED NULL'],
  ['prepaid_at', 'DATETIME NULL'],
  ['prepaid_amount', 'DECIMAL(10,2) NULL'],
];

async function constraintExists(knex, table, name) {
  const [[row]] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`, [table, name]);
  return row.cnt > 0;
}

async function setMethodCheck(knex, values) {
  const drop = (await constraintExists(knex, 'payment_requests', METHOD_CHECK)) ? `DROP CHECK ${METHOD_CHECK}, ` : '';
  await knex.raw(`ALTER TABLE payment_requests ${drop}ADD CONSTRAINT ${METHOD_CHECK}
    CHECK (method IN (${values.map((v) => `'${v}'`).join(',')}))`);
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable(CHOICES))) {
    await knex.raw(`
      CREATE TABLE ${CHOICES} (
        id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
        gym_id      CHAR(36)     NOT NULL,
        purchase_id INT UNSIGNED NOT NULL,
        line_key    VARCHAR(120) NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        PRIMARY KEY (id),
        UNIQUE KEY ipp_purchase_line_unique (purchase_id, line_key),
        KEY ipp_gym_index (gym_id),
        CONSTRAINT ipp_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT ipp_purchase_fk FOREIGN KEY (purchase_id) REFERENCES purchases (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
  const missing = [];
  for (const [name, type] of LINE_COLUMNS) {
    if (!(await knex.schema.hasColumn('billing_event_lines', name))) missing.push(`ADD COLUMN ${name} ${type}`);
  }
  if (missing.length > 0) await knex.raw(`ALTER TABLE billing_event_lines ${missing.join(', ')}`);
  if (!(await constraintExists(knex, 'billing_event_lines', 'bel_prepaid_by_fk'))) {
    await knex.raw(`ALTER TABLE billing_event_lines
      ADD KEY bel_covers_idx (gym_id, covers_date),
      ADD UNIQUE KEY bel_prepaid_by_idx (prepaid_by_line_id),
      ADD CONSTRAINT bel_prepaid_by_fk FOREIGN KEY (prepaid_by_line_id) REFERENCES billing_event_lines (id) ON DELETE SET NULL,
      ADD CONSTRAINT chk_bel_covers_as CHECK (covers_as IS NULL
        OR (covers_as IN ('prepaid','waived') AND covers_date IS NOT NULL AND covers_key IS NOT NULL))`);
  }
  if (!(await knex.schema.hasColumn('billing_events', 'defers_future_start'))) {
    await knex.raw('ALTER TABLE billing_events ADD COLUMN defers_future_start TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT');
  }
  await setMethodCheck(knex, ['provider', 'cash', 'waive', 'card_terminal', 'prepaid']);
};

exports.down = async (knex) => {
  // A `prepaid` attempt moved no money on its own event, which is what `waive` says there.
  await knex.raw("UPDATE payment_requests SET method = 'waive' WHERE method = 'prepaid'");
  await setMethodCheck(knex, ['provider', 'cash', 'waive', 'card_terminal']);
  if (await knex.schema.hasColumn('billing_events', 'defers_future_start')) {
    await knex.raw('ALTER TABLE billing_events DROP COLUMN defers_future_start');
  }
  if (await constraintExists(knex, 'billing_event_lines', 'bel_prepaid_by_fk')) {
    await knex.raw(`ALTER TABLE billing_event_lines
      DROP FOREIGN KEY bel_prepaid_by_fk, DROP CHECK chk_bel_covers_as`);
  }
  // Guarded one by one, so a rollback cut short leaves nothing the next `up` would trip over.
  for (const key of ['bel_covers_idx', 'bel_prepaid_by_idx']) {
    const [[row]] = await knex.raw(
      `SELECT COUNT(*) AS cnt FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billing_event_lines' AND INDEX_NAME = ?`, [key]);
    if (row.cnt > 0) await knex.raw(`ALTER TABLE billing_event_lines DROP KEY ${key}`);
  }
  const present = [];
  for (const [name] of LINE_COLUMNS) {
    if (await knex.schema.hasColumn('billing_event_lines', name)) present.push(`DROP COLUMN ${name}`);
  }
  if (present.length > 0) await knex.raw(`ALTER TABLE billing_event_lines ${present.join(', ')}`);
  await knex.schema.dropTableIfExists(CHOICES);
};
