/**
 * #4331 — Apply by default, per Promotion–Plan association.
 *
 * `promotion_membership_plans.apply_by_default` says this Promotion is
 * preselected when its Plan is added to a membership: ticked in the Admin's
 * Assign Plan editor and applied in the Members App's Add Plan card, removable
 * by staff or the member like any manual choice. It makes nothing mandatory and
 * changes no pricing, eligibility or checkout rule.
 *
 * Written only by `PUT /promotions/:id/plans` (`default_plan_ids`), which refuses
 * a default that conflicts, under the stacking rule, with another active
 * Promotion configured to apply by default for the same Plan
 * (`domain/promotionDefaultApplication.ts`).
 *
 * NOT NULL DEFAULT 0, so every existing association stays a plain one. No CHECK
 * and no backfill.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('promotion_membership_plans', 'apply_by_default'))) {
    await knex.raw('ALTER TABLE promotion_membership_plans ADD COLUMN apply_by_default TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT');
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('promotion_membership_plans', 'apply_by_default')) {
    await knex.raw('ALTER TABLE promotion_membership_plans DROP COLUMN apply_by_default');
  }
};
