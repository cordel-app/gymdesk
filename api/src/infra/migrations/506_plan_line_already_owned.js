/**
 * #3629 stage 3: a member's One per Member plan line is free when that member already
 * holds the Product.
 *
 * `already_owned` on the three plan snapshot line tables (`plan_{session,oneoff,periodical}_snapshots`)
 * records, on a line split per member (`assigned_member_id` set, migration 409), that the
 * member already held its One per Member Product (#2607) when the plan was configured. The
 * line keeps its quantity of one; the billing engine prices it at 0 and the Assigned Plan
 * card shows *Already owned* below the member's name. The flag is written only by
 * `syncPlanLineAllocations()` (`api/src/api/plan-line-allocation.ts`) on a Draft's own plan
 * snapshots and is frozen with the snapshot once the plan is committed, so it survives a
 * reload and is never re-derived from later purchases.
 *
 * `NOT NULL DEFAULT 0`: every existing line was charged and stays charged; nothing is
 * backfilled. No CHECK (`ADD CONSTRAINT` would rebuild the tables under ALGORITHM=COPY, and
 * the column is written as 0/1 by its one writer). One statement per table behind the
 * hasColumn guard, so a failure leaves nothing half-added.
 */

const TABLES = ['plan_session_snapshots', 'plan_oneoff_snapshots', 'plan_periodical_snapshots'];

exports.up = async (knex) => {
  for (const table of TABLES) {
    if (!(await knex.schema.hasColumn(table, 'already_owned'))) {
      await knex.raw(`ALTER TABLE ${table} ADD COLUMN already_owned TINYINT(1) NOT NULL DEFAULT 0`);
    }
  }
};

exports.down = async (knex) => {
  for (const table of TABLES) {
    if (await knex.schema.hasColumn(table, 'already_owned')) {
      await knex.raw(`ALTER TABLE ${table} DROP COLUMN already_owned`);
    }
  }
};
