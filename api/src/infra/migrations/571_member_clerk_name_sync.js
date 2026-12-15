/**
 * #4451 stage 3 — a linked Member's First Name and Last Name reach their Clerk user.
 *
 * Adds `members.clerk_name_sync_pending` (TINYINT(1) NOT NULL DEFAULT 0): 1 while
 * the Member's name has changed (or the Member has just been linked) and Clerk has
 * not yet confirmed holding it as `firstName` / `lastName`. The writer that changes
 * the name or links the account sets it in the same statement; `infra/clerk-name-sync.ts`
 * clears it only once Clerk answered, so a Clerk outage leaves a durable record that
 * the next save, the next staff read of the Member's Clerk status or the Member's
 * next profile read retries.
 *
 * Every existing row starts at 0: a Member linked before this migration keeps the
 * names their Clerk user already holds until their name is next saved. No backfill
 * writes to Clerk.
 *
 * Guarded through information_schema / hasColumn so a re-run after a crash midway
 * finishes the job (MySQL DDL is non-transactional).
 */

const TABLE = 'members';
const COLUMN = 'clerk_name_sync_pending';
const CHECK = 'chk_members_clerk_name_sync_pending';

async function hasCheck(knex, name) {
  const [rows] = await knex.raw(
    'SELECT 1 FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ?',
    [name],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${COLUMN} TINYINT(1) NOT NULL DEFAULT 0 AFTER last_name`);
  }
  if (!(await hasCheck(knex, CHECK))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK (${COLUMN} IN (0, 1))`);
  }
};

exports.down = async (knex) => {
  if (await hasCheck(knex, CHECK)) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${CHECK}`);
  }
  if (await knex.schema.hasColumn(TABLE, COLUMN)) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${COLUMN}`);
  }
};
