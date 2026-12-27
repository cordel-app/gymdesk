/**
 * #4787 — the staff a Member is assigned to, and whether the gym limits its Personal Trainers
 * and Nutritionists to their own Members.
 *
 *  - `member_staff_assignments`: one row per Personal Trainer or Nutritionist named on the
 *    Member's record. History lives in the audit log, so a removed assignment is a deleted row.
 *  - `gyms.staff_member_access`: `all` (every existing gym, so nothing changes for them) or
 *    `assigned`. A new gym is created with `assigned` by the route that creates it.
 *
 * Each statement is guarded: MySQL commits DDL implicitly, so a run that stops half way resumes.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('gyms', 'staff_member_access'))) {
    await knex.raw(`ALTER TABLE gyms
      ADD COLUMN staff_member_access VARCHAR(16) NOT NULL DEFAULT 'all',
      ADD CONSTRAINT chk_gyms_staff_member_access CHECK (staff_member_access IN ('all','assigned'))`);
  }
  if (!(await knex.schema.hasTable('member_staff_assignments'))) {
    await knex.raw(`CREATE TABLE member_staff_assignments (
      gym_id CHAR(36) NOT NULL,
      member_id INT UNSIGNED NOT NULL,
      staff_id INT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      PRIMARY KEY (member_id, staff_id),
      INDEX member_staff_assignments_gym_index (gym_id),
      INDEX member_staff_assignments_staff_index (staff_id),
      CONSTRAINT fk_msa_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_msa_member FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE CASCADE,
      CONSTRAINT fk_msa_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
    )`);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('member_staff_assignments');
  if (await knex.schema.hasColumn('gyms', 'staff_member_access')) {
    await knex.raw('ALTER TABLE gyms DROP CHECK chk_gyms_staff_member_access, DROP COLUMN staff_member_access');
  }
};
