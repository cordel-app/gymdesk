/**
 * #3614: a gym may be put in **Maintenance**, with the expected end of the
 * intervention.
 *
 * `chk_gyms_status` (migration 100) gains `maintenance`, and `gyms.maintenance_until`
 * (DATETIME, UTC, nullable) holds the expected end. The value is shown to the users
 * who are kept out and decides nothing: reaching it does not change the status, which
 * only an administrator moves back (`api/src/domain/gymMaintenance.ts`). Every existing
 * gym keeps its status and has no end; nothing is backfilled. `gyms` is a small table,
 * so the CHECK's rebuild under ALGORITHM=COPY is acceptable here. `down` is lossy on purpose:
 * a gym in Maintenance reopens as Active and its expected end is dropped.
 */

const STATUSES_UP = "('active','inactive','maintenance','deleted')";
const STATUSES_DOWN = "('active','inactive','deleted')";

async function hasCheck(knex) {
  const [rows] = await knex.raw(
    "SELECT 1 FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_gyms_status'",
  );
  return rows.length > 0;
}

// One ALTER when the CHECK exists, so the column is never left unguarded between the two.
async function setCheck(knex, statuses) {
  const add = `ADD CONSTRAINT chk_gyms_status CHECK (status IN ${statuses})`;
  await knex.raw((await hasCheck(knex))
    ? `ALTER TABLE gyms DROP CHECK chk_gyms_status, ${add}`
    : `ALTER TABLE gyms ${add}`);
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('gyms', 'maintenance_until'))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN maintenance_until DATETIME NULL');
  }
  await setCheck(knex, STATUSES_UP);
};

exports.down = async (knex) => {
  // A gym left in maintenance would violate the narrower CHECK: it returns to active.
  await knex.raw("UPDATE gyms SET status = 'active' WHERE status = 'maintenance'");
  await setCheck(knex, STATUSES_DOWN);
  if (await knex.schema.hasColumn('gyms', 'maintenance_until')) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN maintenance_until');
  }
};
