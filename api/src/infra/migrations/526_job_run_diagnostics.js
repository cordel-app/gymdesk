/**
 * #3808 stage 1: Debug and Sandbox manual runs of a system job, scoped to one gym or all,
 * with one diagnostic row per entity the run evaluated.
 *
 * `job_run_log` gains the run's mode and gym scope. `run_mode` is NULL for an ordinary run
 * (scheduled, or the plain manual Play) and `debug` | `sandbox` for a diagnostic one; like
 * `job` it has no CHECK (`domain/jobDiagnostics.ts` is the closed set), so this table, which
 * grows every 15 minutes, takes no `ALGORITHM=COPY` rebuild. `gym_scope_id` / `gym_scope_name`
 * name the gym a diagnostic run was limited to (NULL = all gyms); the name is a snapshot and
 * there is no FK, so a deleted gym does not change what a past run says it targeted.
 *
 * `job_run_report_rows` holds the per-entity report: written in batches while the run
 * progresses (so a run that fails part way keeps what it had evaluated), outside the job's
 * own transaction (so a Sandbox rollback never takes the report with it), and deleted with
 * its run. Like the run log it is system data, not a tenant's: `gym_id` is what the row is
 * about, not an owner, and it carries no FK for the same reason the scope does.
 */
exports.up = async function up(knex) {
  if (!(await knex.schema.hasColumn('job_run_log', 'run_mode'))) {
    await knex.raw(`
      ALTER TABLE job_run_log
        ADD COLUMN run_mode VARCHAR(10) NULL AFTER status,
        ADD COLUMN gym_scope_id CHAR(36) NULL AFTER run_mode,
        ADD COLUMN gym_scope_name VARCHAR(255) NULL AFTER gym_scope_id
    `);
  }
  if (await knex.schema.hasTable('job_run_report_rows')) return;
  await knex.raw(`
    CREATE TABLE job_run_report_rows (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      job_run_log_id BIGINT UNSIGNED NOT NULL,
      gym_id CHAR(36) NULL,
      gym_name VARCHAR(255) NULL,
      member_id VARCHAR(64) NULL,
      member_name VARCHAR(255) NULL,
      entity_name VARCHAR(255) NULL,
      entity_id VARCHAR(64) NULL,
      related_entity_name VARCHAR(255) NULL,
      related_entity_id VARCHAR(64) NULL,
      process_status VARCHAR(10) NOT NULL,
      amount DECIMAL(14,2) NULL,
      provider_status VARCHAR(64) NULL,
      provider_message VARCHAR(500) NULL,
      internal_message VARCHAR(500) NULL,
      CONSTRAINT chk_jrrr_process_status CHECK (process_status IN ('processed','skipped','failed')),
      CONSTRAINT fk_jrrr_run FOREIGN KEY (job_run_log_id) REFERENCES job_run_log (id) ON DELETE CASCADE,
      INDEX jrrr_run_index (job_run_log_id, id)
    )
  `);
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('job_run_report_rows');
  if (await knex.schema.hasColumn('job_run_log', 'run_mode')) {
    await knex.raw('ALTER TABLE job_run_log DROP COLUMN run_mode, DROP COLUMN gym_scope_id, DROP COLUMN gym_scope_name');
  }
};
