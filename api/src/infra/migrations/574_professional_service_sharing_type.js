/**
 * #4493 stage 1: a Professional Service's Sharing Type — `family` (the members
 * of one family attending one shared session consume one unit between them)
 * or `individual` (each participant consumes their own unit). Required, so
 * NOT NULL; every existing service (Base and gym-owned) takes the DEFAULT
 * `family`, which is what the balance already does today: a Product linked to
 * a service is always Family (#2662) and a family booking deducts one unit
 * (#2902). Configuration only until #4493 stage 2 reads it. Re-entrant.
 *
 * The accepted set is `SERVICE_SHARING_TYPES` in
 * `api/src/domain/serviceSharingType.ts`.
 */
const TABLE = 'professional_services';
const COLUMN = 'sharing_type';
const CHECK = 'chk_professional_services_sharing_type';

const hasColumn = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`, [TABLE, COLUMN]);
  return rows.length > 0;
};

const hasCheck = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`, [TABLE, CHECK]);
  return rows.length > 0;
};

exports.up = async (knex) => {
  if (!(await hasColumn(knex))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${COLUMN} VARCHAR(20) NOT NULL DEFAULT 'family'`);
  }
  if (!(await hasCheck(knex))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK (${COLUMN} IN ('individual','family'))`);
  }
};

exports.down = async (knex) => {
  if (await hasCheck(knex)) await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${CHECK}`);
  if (await hasColumn(knex)) await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${COLUMN}`);
};
