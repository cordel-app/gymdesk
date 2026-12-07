/**
 * #4060 — a Staff member may hold several profiles.
 *
 * `staff_profiles` holds a Staff record's whole profile selection, one row per
 * profile (`UNIQUE (staff_id, profile)`); `staff.profile` keeps the **primary**
 * one (the first in the canonical order, `api/src/domain/staffProfiles.ts`),
 * which is what the list sorts and filters on and what `gym_memberships.role`
 * is derived from. A person's access is the union of their profiles' roles,
 * read at request time from this table.
 *
 * The combined *Personal Trainer & Nutritionist* profile is retired. Its holders
 * become *Personal Trainer* (primary) + *Nutritionist* — whose union is exactly
 * the combined profile's access in every module and feature override — and their
 * login's `trainer_perf_nutrition` role becomes `trainer_performance`, with the
 * Nutritionist role coming from the second profile. Every other Staff record gets
 * one row for the profile it already has, so nobody's access changes. The role
 * CHECK is narrowed only after no row holds the retired value.
 *
 * Every step is guarded so a retry after a partial failure resumes (MySQL DDL is
 * not transactional).
 */

const COMBINED = 'Personal Trainer & Nutritionist';
const ROLES = ['admin', 'trainer_performance', 'front_desk', 'accountant', 'nutritionist', 'member'];
const PREVIOUS_ROLES = ['admin', 'trainer_performance', 'trainer_perf_nutrition', 'front_desk', 'accountant', 'nutritionist', 'member'];

async function roleCheckExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'gym_memberships'
        AND CONSTRAINT_NAME = 'gym_memberships_role_check' AND CONSTRAINT_TYPE = 'CHECK'`,
  );
  return rows.length > 0;
}

async function setRoleCheck(knex, roles) {
  if (await roleCheckExists(knex)) {
    await knex.raw('ALTER TABLE gym_memberships DROP CHECK gym_memberships_role_check');
  }
  await knex.raw(
    `ALTER TABLE gym_memberships ADD CONSTRAINT gym_memberships_role_check CHECK (role IN (${roles.map(() => '?').join(',')}))`,
    roles,
  );
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable('staff_profiles'))) {
    await knex.schema.createTable('staff_profiles', (t) => {
      t.increments('id').primary();
      t.specificType('gym_id', 'char(36)').notNullable()
        .references('id').inTable('gyms').onDelete('CASCADE');
      t.integer('staff_id').unsigned().notNullable()
        .references('id').inTable('staff').onDelete('CASCADE');
      t.string('profile', 80).notNullable();
      t.datetime('created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP'));
      t.unique(['staff_id', 'profile'], 'staff_profiles_staff_profile_unique');
      t.index(['gym_id', 'profile'], 'staff_profiles_gym_profile_index');
    });
  }

  // The combined profile becomes its two halves (primary first).
  await knex.raw(
    `INSERT IGNORE INTO staff_profiles (gym_id, staff_id, profile)
     SELECT gym_id, id, 'Personal Trainer' FROM staff WHERE profile = ?`,
    [COMBINED],
  );
  await knex.raw(
    `INSERT IGNORE INTO staff_profiles (gym_id, staff_id, profile)
     SELECT gym_id, id, 'Nutritionist' FROM staff WHERE profile = ?`,
    [COMBINED],
  );
  await knex.raw(`UPDATE staff SET profile = 'Personal Trainer' WHERE profile = ?`, [COMBINED]);

  // Every other record keeps the one profile it has.
  await knex.raw(
    `INSERT IGNORE INTO staff_profiles (gym_id, staff_id, profile)
     SELECT s.gym_id, s.id, s.profile FROM staff s
      WHERE NOT EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.staff_id = s.id)`,
  );

  // A login with the retired role: the primary role is the trainer's; the
  // Nutritionist role is the second profile's. A membership with no live Staff
  // record behind it (none should exist) is given a Staff-less fallback of
  // trainer_performance too, and is reported so it can be reviewed.
  const [orphans] = await knex.raw(
    `SELECT gm.id FROM gym_memberships gm
      WHERE gm.role = 'trainer_perf_nutrition'
        AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.gym_membership_id = gm.id AND s.deleted_at IS NULL)`,
  );
  if (orphans.length) {
    // eslint-disable-next-line no-console
    console.warn(`[549] trainer_perf_nutrition memberships with no live Staff record (now trainer_performance only): ${orphans.map((r) => r.id).join(', ')}`);
  }
  await knex.raw(`UPDATE gym_memberships SET role = 'trainer_performance' WHERE role = 'trainer_perf_nutrition'`);

  await setRoleCheck(knex, ROLES);
};

exports.down = async (knex) => {
  await setRoleCheck(knex, PREVIOUS_ROLES);
  // Best effort: a Personal Trainer who is also a Nutritionist becomes the
  // combined profile again; any other extra profile is lost.
  await knex.raw(
    `UPDATE staff s SET s.profile = ?
      WHERE EXISTS (SELECT 1 FROM staff_profiles a WHERE a.staff_id = s.id AND a.profile = 'Personal Trainer')
        AND EXISTS (SELECT 1 FROM staff_profiles b WHERE b.staff_id = s.id AND b.profile = 'Nutritionist')`,
    [COMBINED],
  );
  await knex.raw(
    `UPDATE gym_memberships gm JOIN staff s ON s.gym_membership_id = gm.id
        SET gm.role = 'trainer_perf_nutrition'
      WHERE s.profile = ? AND gm.role = 'trainer_performance'`,
    [COMBINED],
  );
  await knex.schema.dropTableIfExists('staff_profiles');
};
