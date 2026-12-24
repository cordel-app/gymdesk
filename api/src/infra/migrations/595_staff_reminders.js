/**
 * #4746: staff reminders. One row per reminder, whoever it is addressed to, and
 * one row per recipient rule (`staff_reminder_recipients`), so a reminder with
 * several recipients keeps one identity and one status.
 *
 * `created_by_user_id` is the creator's Clerk user id: what the `self` recipient
 * and the creator's own rights are judged by (`created_by` is the display text).
 * Two new, empty tables; nothing existing changes.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable('staff_reminders'))) {
    await knex.raw(`
      CREATE TABLE staff_reminders (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        gym_id CHAR(36) NOT NULL,
        summary VARCHAR(120) NOT NULL,
        description TEXT NULL,
        icon VARCHAR(40) NULL,
        due_mode VARCHAR(10) NOT NULL,
        due_date DATE NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        created_by_user_id VARCHAR(255) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
        created_by VARCHAR(255) NULL,
        modified_at DATETIME NULL,
        modified_by VARCHAR(255) NULL,
        KEY staff_reminders_gym_status_index (gym_id, status),
        CONSTRAINT staff_reminders_gym_id_foreign FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT chk_staff_reminders_status CHECK (status IN ('pending', 'done', 'deleted')),
        CONSTRAINT chk_staff_reminders_due_mode CHECK (due_mode IN ('before', 'on', 'none')),
        CONSTRAINT chk_staff_reminders_due_date CHECK ((due_mode = 'none') = (due_date IS NULL))
      )`);
  }
  if (!(await knex.schema.hasTable('staff_reminder_recipients'))) {
    await knex.raw(`
      CREATE TABLE staff_reminder_recipients (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        gym_id CHAR(36) NOT NULL,
        reminder_id INT UNSIGNED NOT NULL,
        kind VARCHAR(10) NOT NULL,
        staff_id INT UNSIGNED NULL,
        profile VARCHAR(50) NULL,
        KEY staff_reminder_recipients_reminder_index (reminder_id),
        CONSTRAINT staff_reminder_recipients_gym_id_foreign FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT staff_reminder_recipients_reminder_id_foreign FOREIGN KEY (reminder_id) REFERENCES staff_reminders (id) ON DELETE CASCADE,
        CONSTRAINT staff_reminder_recipients_staff_id_foreign FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE,
        CONSTRAINT chk_staff_reminder_recipients_kind CHECK (kind IN ('self', 'staff', 'profile', 'all')),
        CONSTRAINT chk_staff_reminder_recipients_profile CHECK ((kind = 'profile') = (profile IS NOT NULL)),
        CONSTRAINT chk_staff_reminder_recipients_staff_id CHECK ((kind = 'staff') = (staff_id IS NOT NULL))
      )`);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('staff_reminder_recipients');
  await knex.schema.dropTableIfExists('staff_reminders');
};
