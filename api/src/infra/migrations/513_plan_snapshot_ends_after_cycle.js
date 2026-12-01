/**
 * #3726 — a non-renewing assignment ends after one complete cycle.
 *
 * Until now Auto Renew = No meant the Free -> Pre-paid -> Paid -> Bonus cycle
 * ran once and the contract then billed its regular fee for ever (#1130's
 * answer C). The owner's decision on #3726 (2026-12-01):
 *
 *   > When a Plan is assigned to a Member, the resulting billing must honor
 *   > Auto-renew = No and stop recurring billing after that one cycle [...]
 *   > Existing Assigned Plan snapshots must remain unchanged. Apply this
 *   > behavior only to new assignments/snapshots created after the change.
 *
 * `plan_snapshots.ends_after_cycle` is that record. It is written 1 only by the
 * writers that freeze a Plan onto a new snapshot (`snapshotProductSetFromPlan()`,
 * `addPlanSnapshotToVersion()`) when the Plan does not renew, and copied as is
 * by `copyPlanSnapshotToVersion()`; the end date is derived from the frozen
 * durations (`planDurationContractEnd()`), never stored, so a Draft whose start
 * date moves keeps an end that moves with it.
 *
 * ## The backfill is the column default
 *
 * `NOT NULL DEFAULT 0` writes 0 into every snapshot that exists when this runs,
 * so no existing assignment changes what it bills — migration 230's device.
 *
 * ## No CHECK, no index
 *
 * A `TINYINT(1)` written only as `? 1 : 0` and read through
 * `toPlanDurationRepeats()`; `ADD CONSTRAINT` would rebuild `plan_snapshots`
 * under `ALGORITHM=COPY` for nothing. It is never a predicate.
 */

const TABLE = 'plan_snapshots';
const COLUMN = 'ends_after_cycle';

exports.up = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, COLUMN)) return;
  await knex.schema.alterTable(TABLE, (t) => {
    t.boolean(COLUMN).notNullable().defaultTo(false);
  });
};

exports.down = async (knex) => {
  // Roll the application half back first: the snapshot writers and the billing
  // loaders name this column, so dropping it under a deployed API answers
  // ER_BAD_FIELD_ERROR on every assignment path.
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) return;
  await knex.schema.alterTable(TABLE, (t) => t.dropColumn(COLUMN));
};
