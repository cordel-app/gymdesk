/**
 * #4734: an Assigned Training Plan is one row, in `member_training_plans`.
 *
 * It was two: `training_plans` held the plan (texts, dates, status, and every foreign key of its
 * content: workouts, translations, numbered-workout selections, version Drafts), and
 * `member_training_plans` held the assignment (its own copy of name, status and dates).
 *
 * The plan table is the one that is kept, under the assignment table's name: one atomic RENAME
 * swaps the two, the assignment's facts are folded into the plan, and the assignment table is
 * dropped. A plan keeps its id, so no workout, block, exercise, log, translation,
 * selection or `draft_of_plan_id` moves: InnoDB carries their foreign keys along with the rename.
 * What did point at an assignment id is re-pointed: `members.member_training_plan_id` and the
 * audit rows of `member_training_plan`.
 *
 * How one row is made of two (the plan's latest assignment is the one that counts):
 *  - name, description, member notes, start date: the plan's. Every edit wrote them there and
 *    never on the assignment, so where the two differ the assignment's is the older copy.
 *  - status: in force only when both were (what the Members App required). A deleted plan stays
 *    deleted; an assignment that ended (completed / cancelled) gives its status; under an active
 *    assignment the plan's own status stands (a plan completed there is completed).
 *  - end date: the plan's; an assignment that ended a still-open plan gives its own. An ended plan
 *    with neither takes its last modification (migration 487's rule), never a day before its start.
 *    A plan in force with none takes the assignment's only when that day has not passed: until now
 *    the Members App read the plan's alone, so a past one would hide a plan the member is using.
 *  - a plan that was never assigned is a Draft: no member ever saw it, and one that kept an
 *    active or completed status would now enter their schedule and history.
 *  - an older, second assignment of one plan becomes a history row of its own, without content
 *    (none of the application's writers creates one); its audit rows follow the plan.
 *
 * The data step is one transaction with a marker row, so a run that stops half way resumes without
 * folding twice. One-way: the two copies cannot be told apart again.
 */

const PLANS = 'training_plans';
const TARGET = 'member_training_plans';
const RETIRED = 'member_training_plans_retired_594';
const MARKER = 'migration_594_fold';
const POINTER_FK = 'members_member_training_plan_id_foreign';
const OLD_CHECK = 'training_plans_status_check';
const CHECK = 'chk_member_training_plans_status';

// DDL commits implicitly in MySQL; only fold() needs a transaction, and it opens its own.
exports.config = { transaction: false };

async function constraintExists(knex, table, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`, [table, name]);
  return rows.length > 0;
}

async function indexExists(knex, table, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`, [table, name]);
  return rows.length > 0;
}

const LATEST = `LEFT JOIN ${RETIRED} a ON a.id = (SELECT MAX(x.id) FROM ${RETIRED} x WHERE x.training_plan_id = p.id)`;
const LAST_TOUCHED = 'GREATEST(p.start_date, DATE(COALESCE(p.modified_at, p.created_at)))';

async function fold(trx) {
  const one = async (sql) => Number((await trx.raw(sql))[0][0].n);
  const summary = {
    plans: await one(`SELECT COUNT(*) n FROM ${TARGET}`),
    assignments: await one(`SELECT COUNT(*) n FROM ${RETIRED}`),
    never_assigned_made_draft: await one(
      `SELECT COUNT(*) n FROM ${TARGET} p ${LATEST} WHERE a.id IS NULL AND p.status NOT IN ('draft', 'deleted')`),
    assignment_name_was_stale: await one(
      `SELECT COUNT(*) n FROM ${TARGET} p ${LATEST} WHERE a.name IS NOT NULL AND a.name <> p.name`),
    past_assignment_end_ignored: await one(
      `SELECT COUNT(*) n FROM ${TARGET} p ${LATEST}
        WHERE p.status = 'active' AND a.status = 'active' AND p.end_date IS NULL AND a.end_date < UTC_DATE()`),
  };

  // What a Draft no longer says is only in this line afterwards.
  const [reopened] = await trx.raw(
    `SELECT p.id, p.status, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS end_date FROM ${TARGET} p ${LATEST}
      WHERE a.id IS NULL AND p.status NOT IN ('draft', 'deleted')`);
  if (reopened.length > 0) console.log(`migration 594: never assigned, now Draft ${JSON.stringify(reopened)}`);

  // The end date first: it is decided from both statuses as they were.
  await trx.raw(`
    UPDATE ${TARGET} p ${LATEST}
       SET p.end_date = CASE
             WHEN p.status = 'deleted' THEN p.end_date
             WHEN a.id IS NULL THEN IF(p.status = 'draft', p.end_date, NULL)
             WHEN a.status <> 'active' AND p.status IN ('active', 'draft')
               THEN GREATEST(p.start_date, COALESCE(a.end_date, p.end_date, ${LAST_TOUCHED}))
             WHEN a.status <> 'active' OR p.status IN ('completed', 'expired')
               THEN GREATEST(p.start_date, COALESCE(p.end_date, a.end_date, ${LAST_TOUCHED}))
             WHEN p.end_date IS NULL AND a.end_date >= UTC_DATE() THEN a.end_date
             ELSE p.end_date
           END`);
  await trx.raw(`
    UPDATE ${TARGET} p ${LATEST}
       SET p.created_by = COALESCE(p.created_by, a.created_by),
           p.assigned_by_membership_id = COALESCE(p.assigned_by_membership_id, a.assigned_by_membership_id)
     WHERE a.id IS NOT NULL`);
  await trx.raw(`
    UPDATE ${TARGET} p ${LATEST}
       SET p.status = CASE
             WHEN p.status = 'deleted' THEN 'deleted'
             WHEN a.id IS NULL THEN 'draft'
             WHEN a.status <> 'active' THEN a.status
             ELSE p.status
           END`);

  // Both id spaces overlap, so each of these must run exactly once: the marker below commits with them.
  await trx.raw(`UPDATE members m JOIN ${RETIRED} a ON a.id = m.member_training_plan_id SET m.member_training_plan_id = a.training_plan_id`);
  await trx.raw(`
    UPDATE audit_logs l JOIN ${RETIRED} a
        ON a.gym_id = l.gym_id
       AND a.id = IF(l.entity_id REGEXP '^[0-9]+$', CAST(l.entity_id AS UNSIGNED), NULL)
       SET l.entity_id = CAST(a.training_plan_id AS CHAR)
     WHERE l.entity_type = 'member_training_plan'`);

  const [older] = await trx.raw(`
    INSERT INTO ${TARGET}
      (gym_id, member_id, template_id, name, description, status, start_date, end_date, created_at, created_by,
       assigned_by_membership_id, deleted_at, deleted_by)
    SELECT a.gym_id, a.member_id, a.template_id, COALESCE(a.name, p.name), a.description,
           CASE WHEN p.status = 'deleted' THEN 'deleted' WHEN a.status = 'active' THEN 'completed' ELSE a.status END,
           COALESCE(a.start_date, DATE(a.created_at)),
           GREATEST(COALESCE(a.end_date, a.start_date, DATE(a.created_at)), COALESCE(a.start_date, DATE(a.created_at))),
           a.created_at, a.created_by, a.assigned_by_membership_id,
           IF(p.status = 'deleted', p.deleted_at, NULL), IF(p.status = 'deleted', p.deleted_by, NULL)
      FROM ${RETIRED} a
      JOIN ${TARGET} p ON p.id = a.training_plan_id
     WHERE a.id < (SELECT MAX(x.id) FROM ${RETIRED} x WHERE x.training_plan_id = a.training_plan_id)`);
  summary.older_assignments_kept = older.affectedRows;

  const lost = await one(`SELECT COUNT(*) n FROM ${TARGET}`) - summary.plans - summary.older_assignments_kept;
  const endedOpen = await one(
    `SELECT COUNT(*) n FROM ${TARGET} WHERE status IN ('completed', 'cancelled', 'expired') AND end_date IS NULL`);
  const unassignedInForce = await one(
    `SELECT COUNT(*) n FROM ${TARGET} p WHERE p.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM ${RETIRED} a WHERE a.training_plan_id = p.id AND a.status = 'active')`);
  if (lost !== 0 || endedOpen !== 0 || unassignedInForce !== 0) {
    throw new Error(`migration 594: verification failed, nothing folded: ${JSON.stringify({ lost, endedOpen, unassignedInForce })}`);
  }
  await trx.raw(`INSERT INTO ${MARKER} (id) VALUES (1)`);
  console.log(`migration 594: assigned training plans consolidated ${JSON.stringify(summary)}`);
}

exports.up = async (knex) => {
  if (await knex.schema.hasTable(PLANS)) {
    await knex.raw(`CREATE TABLE IF NOT EXISTS ${MARKER} (id INT NOT NULL PRIMARY KEY)`);
    // An assignment can be cancelled, a plan could not: the one table takes both sets.
    if (!(await constraintExists(knex, PLANS, CHECK))) {
      const dropOld = (await constraintExists(knex, PLANS, OLD_CHECK)) ? `DROP CHECK ${OLD_CHECK}, ` : '';
      await knex.raw(`ALTER TABLE ${PLANS} ${dropOld}ADD CONSTRAINT ${CHECK}
        CHECK (status IN ('draft', 'active', 'completed', 'expired', 'cancelled', 'deleted'))`);
    }
    if (await constraintExists(knex, 'members', POINTER_FK)) {
      await knex.raw(`ALTER TABLE members DROP FOREIGN KEY ${POINTER_FK}`);
    }
    // One atomic statement, and before the data moves: an API still running the old code then fails
    // on the missing table instead of writing to rows that are already folded.
    await knex.raw(`RENAME TABLE ${TARGET} TO ${RETIRED}, ${PLANS} TO ${TARGET}`);
  }

  if (await knex.schema.hasTable(RETIRED)) {
    const [done] = await knex.raw(`SELECT 1 FROM ${MARKER}`);
    if (done.length === 0) await knex.transaction(fold);
    await knex.raw(`DROP TABLE ${RETIRED}`);
  }
  if (await indexExists(knex, TARGET, 'training_plans_gym_member_index')) {
    await knex.raw(`ALTER TABLE ${TARGET} RENAME INDEX training_plans_gym_member_index TO mtp_gym_member_index`);
  }
  if (!(await constraintExists(knex, 'members', POINTER_FK))) {
    await knex.raw(`
      UPDATE members m LEFT JOIN ${TARGET} p ON p.id = m.member_training_plan_id
         SET m.member_training_plan_id = NULL
       WHERE m.member_training_plan_id IS NOT NULL AND p.id IS NULL`);
    await knex.raw(`ALTER TABLE members ADD CONSTRAINT ${POINTER_FK}
      FOREIGN KEY (member_training_plan_id) REFERENCES ${TARGET} (id) ON DELETE SET NULL`);
  }
  await knex.raw(`DROP TABLE IF EXISTS ${MARKER}`);
};

exports.down = async () => {
  throw new Error('594 is one-way: training_plans and its assignment rows were merged into member_training_plans');
};
