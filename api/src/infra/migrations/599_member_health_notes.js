/**
 * #4786 — a Member's health information (injuries, conditions, limitations) in a field of its
 * own, apart from the administrative `notes`. Existing notes are not moved or read.
 *
 * A nullable column added last is an INSTANT change: the table is not rebuilt. The statement
 * is guarded because MySQL commits DDL implicitly. Rolling back is refused while it holds data.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('members', 'health_notes'))) {
    await knex.raw('ALTER TABLE members ADD COLUMN health_notes TEXT NULL, ALGORITHM=INSTANT');
  }
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('members', 'health_notes'))) return;
  const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM members WHERE health_notes IS NOT NULL');
  if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} members have health notes`);
  await knex.raw('ALTER TABLE members DROP COLUMN health_notes');
};
