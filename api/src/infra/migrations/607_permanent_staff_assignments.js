/**
 * #4840 — a Member's assigned staff can be **Permanent**, and the two tabs that show the
 * assignments have their own feature flags.
 *
 *  - `member_staff_assignments.is_permanent`: 0 for every existing assignment, so nothing changes
 *    for them. What it protects is said in `api/member-assigned-staff.ts`.
 *  - `membership.members.assigned_staff` and `organization.staff.assigned_members`: seeded on. The
 *    tabs also need the gym to limit its trainers to their own Members.
 *
 * Each statement is guarded: MySQL commits DDL implicitly, so a run that stops half way resumes.
 */
exports.config = { transaction: false };

const FLAGS = ['membership.members.assigned_staff', 'organization.staff.assigned_members'];

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('member_staff_assignments', 'is_permanent'))) {
    await knex.raw('ALTER TABLE member_staff_assignments ADD COLUMN is_permanent TINYINT(1) NOT NULL DEFAULT 0');
  }
  for (const key of FLAGS) {
    await knex.raw('INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 1, UTC_TIMESTAMP())', [key]);
  }
};

exports.down = async (knex) => {
  await knex('feature_flags').whereIn('feature_key', FLAGS).del();
  if (await knex.schema.hasColumn('member_staff_assignments', 'is_permanent')) {
    await knex.raw('ALTER TABLE member_staff_assignments DROP COLUMN is_permanent');
  }
};
