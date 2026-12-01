/**
 * #3620: a Promotion's enrollment status — Public or Staff Only — beside its
 * lifecycle status, as a Membership Plan and a Product already have one.
 *
 * `public` means the Members App may offer the Promotion; `staff_only` means only
 * staff apply it. The two values live in `api/src/domain/promotionEnrollment.ts`
 * (`PROMOTION_ENROLLMENT_STATUSES`) and in the CHECK below, so a new value goes in
 * both places.
 *
 * NOT NULL DEFAULT 'public', backfilled to `public`: every active Promotion was
 * offered in the Members App before this column existed, so `public` is what each
 * existing row already meant and no gym's offers change on deploy. The rule this
 * ticket adds (a Public Product Promotion may not carry a Mandatory line whose
 * Product is Staff Only) is enforced on writes only, as a change that introduces
 * a conflict; nothing is rewritten here.
 *
 * `promotions` is small; adding a column with a CHECK rebuilds it under COPY.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('promotions', 'enrollment_status'))) {
    await knex.raw(
      "ALTER TABLE promotions ADD COLUMN enrollment_status VARCHAR(20) NOT NULL DEFAULT 'public' " +
      'AFTER lifecycle_status, ' +
      "ADD CONSTRAINT chk_promotions_enrollment_status CHECK (enrollment_status IN ('public', 'staff_only'))",
    );
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('promotions', 'enrollment_status')) {
    await knex.raw(
      'ALTER TABLE promotions DROP CHECK chk_promotions_enrollment_status, DROP COLUMN enrollment_status',
    );
  }
};
