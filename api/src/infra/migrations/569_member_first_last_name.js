/**
 * #4451 stage 1 — a Member's name is a First Name and a Last Name.
 *
 * Adds `members.first_name` and `members.last_name` (nullable, no CHECK: the
 * writers decide them through `domain/memberName.ts`) and backfills every
 * existing row from `members.name` with the issue's rule: the first
 * whitespace-delimited word is the First Name, the remaining words joined with
 * single spaces the Last Name (NULL when there is only one word). Nothing is
 * discarded and `name` is not rewritten: it stays as the composed full name every
 * reader still shows, written by every writer from the same module.
 *
 * The rule is restated here (a migration must not import application code); the
 * unit test `member-name.unit.test.ts` keeps this copy in step with
 * `splitMemberName()`. A row whose `first_name` is already set is left alone, so
 * the migration is repeatable.
 */

const TABLE = 'members';
const BATCH = 500;

function splitName(name) {
  if (typeof name !== 'string') return { first: '', last: '' };
  const words = name.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return { first: '', last: '' };
  return { first: words[0], last: words.slice(1).join(' ') };
}

exports.splitName = splitName;

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'first_name'))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN first_name VARCHAR(255) NULL AFTER name`);
  }
  if (!(await knex.schema.hasColumn(TABLE, 'last_name'))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN last_name VARCHAR(255) NULL AFTER first_name`);
  }

  let lastId = 0;
  for (;;) {
    const [rows] = await knex.raw(
      `SELECT id, name FROM ${TABLE} WHERE id > ? AND first_name IS NULL ORDER BY id LIMIT ${BATCH}`,
      [lastId],
    );
    if (rows.length === 0) break;
    // One statement per batch: a CASE per column keyed on the row's id.
    const firstCases = [];
    const lastCases = [];
    const params = [];
    const lastParams = [];
    const ids = [];
    for (const row of rows) {
      const { first, last } = splitName(row.name);
      firstCases.push('WHEN ? THEN ?');
      params.push(row.id, first);
      lastCases.push('WHEN ? THEN ?');
      lastParams.push(row.id, last.length > 0 ? last : null);
      ids.push(row.id);
    }
    await knex.raw(
      `UPDATE ${TABLE}
          SET first_name = CASE id ${firstCases.join(' ')} END,
              last_name = CASE id ${lastCases.join(' ')} END
        WHERE id IN (${ids.map(() => '?').join(', ')}) AND first_name IS NULL`,
      [...params, ...lastParams, ...ids],
    );
    lastId = rows[rows.length - 1].id;
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, 'last_name')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN last_name`);
  }
  if (await knex.schema.hasColumn(TABLE, 'first_name')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN first_name`);
  }
};
