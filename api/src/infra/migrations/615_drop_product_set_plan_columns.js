/**
 * #4881 stage 4 — drops `product_sets.membership_plan_id` and `product_sets.ends_at` (migration 246).
 *
 * Both repeated a value of the plan the set linked first, which made that plan stand for the set. A set's
 * plans are the plan snapshots it links (`product_set_plan_snapshots`), each with its own Membership Plan
 * and dates; when the set ends is read over all of them (`setPlansEndAtSql()`). `starts_at` stays: it is
 * the version's own date, which a set with no plan has too. No backfill: every value is on the snapshots.
 *
 * Deploy with the API (the previous API writes and reads both columns). One guarded ALTER, so a re-run
 * after a failure resumes; it waits at most 30 s for its metadata lock. `down` re-adds the columns, their
 * key and foreign key, and refills them from each set's first billable plan, as the previous API kept them.
 */
exports.config = { transaction: false };

const TABLE = 'product_sets';
const FK = 'product_sets_plan_fk';

async function constraintExists(knex) {
  const [[row]] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`, [TABLE, FK]);
  return Number(row.cnt) > 0;
}

async function indexExists(knex) {
  const [[row]] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`, [TABLE, FK]);
  return Number(row.cnt) > 0;
}

async function alter(knex, clauses) {
  if (clauses.length === 0) return;
  // Session variables are per connection, so the timeout and the ALTER share one.
  const connection = await knex.client.acquireConnection();
  try {
    await knex.raw('SET SESSION lock_wait_timeout = 30').connection(connection);
    await knex.raw(`ALTER TABLE ${TABLE} ${clauses.join(', ')}`).connection(connection);
  } finally {
    try {
      await knex.raw('SET SESSION lock_wait_timeout = DEFAULT').connection(connection);
    } catch {
      // The connection is gone: the ALTER's own error is the one to report.
    } finally {
      await knex.client.releaseConnection(connection);
    }
  }
}

exports.up = async (knex) => {
  const clauses = [];
  if (await constraintExists(knex)) clauses.push(`DROP FOREIGN KEY ${FK}`);
  if (await indexExists(knex)) clauses.push(`DROP KEY ${FK}`);
  for (const column of ['membership_plan_id', 'ends_at']) {
    if (await knex.schema.hasColumn(TABLE, column)) clauses.push(`DROP COLUMN ${column}`);
  }
  await alter(knex, clauses);
};

exports.down = async (knex) => {
  const columns = [];
  if (!(await knex.schema.hasColumn(TABLE, 'membership_plan_id'))) columns.push('ADD COLUMN membership_plan_id INT UNSIGNED NULL AFTER status');
  if (!(await knex.schema.hasColumn(TABLE, 'ends_at'))) columns.push('ADD COLUMN ends_at DATE NULL AFTER starts_at');
  await alter(knex, columns);
  await knex.raw(`
    UPDATE ${TABLE} ps
      JOIN (SELECT product_set_id, MIN(id) AS id FROM product_set_plan_snapshots
             WHERE entitlement_only = 0 GROUP BY product_set_id) f ON f.product_set_id = ps.id
      JOIN product_set_plan_snapshots j ON j.id = f.id
      JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
       SET ps.membership_plan_id = s.membership_plan_id, ps.ends_at = s.ends_at`);
  const constraints = [];
  if (!(await indexExists(knex))) constraints.push(`ADD KEY ${FK} (membership_plan_id)`);
  if (!(await constraintExists(knex))) {
    constraints.push(`ADD CONSTRAINT ${FK} FOREIGN KEY (membership_plan_id) REFERENCES membership_plans (id) ON DELETE RESTRICT`);
  }
  await alter(knex, constraints);
};
