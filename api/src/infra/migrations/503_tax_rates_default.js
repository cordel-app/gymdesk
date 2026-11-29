/**
 * #3615 — exactly one default tax rate per gym.
 *
 * `tax_rates.is_default` marks the rate a new Membership Plan and a new Product
 * are created with. `default_gym_key` (VIRTUAL, the migration-183 device) is the
 * gym's id while the row is a live default and NULL otherwise, and its UNIQUE
 * index is what guarantees a gym never holds two. "At least one" is the
 * application's (`POST /taxes/:id/default` moves it in one transaction, and the
 * default can be neither deactivated nor deleted).
 *
 * Backfill: each gym's default becomes its active system rate (`is_system = 1`,
 * seeded as "Standard VAT 21%"), else its lowest-id active rate. A gym with no
 * active rate gets none (there is nothing to point at).
 *
 * A Membership Plan still on the retired "Default" option (`tax_rate_id` NULL)
 * is pointed at the gym's system rate, the rate it was already priced at
 * (`selectPlanTaxRates()`), so no price split moves. No Product is touched.
 * That plan backfill is one-way: `down()` cannot tell those plans from ones that
 * chose the rate on purpose, and the price split is the same either way.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('tax_rates', 'is_default'))) {
    await knex.raw(`
      ALTER TABLE tax_rates
        ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0,
        ADD COLUMN default_gym_key CHAR(36) GENERATED ALWAYS AS (
          IF(is_default = 1 AND deleted_at IS NULL, gym_id, NULL)
        ) VIRTUAL,
        ADD UNIQUE KEY tax_rates_one_default (default_gym_key)
    `);
  }

  // The "already has a default" check lives inside the grouped derived table,
  // which MySQL must materialize, so the UPDATE never reads `tax_rates` directly
  // (error 1093). Only an active rate is picked: the default cannot be inactive.
  await knex.raw(`
    UPDATE tax_rates tr
      JOIN (
        SELECT gym_id,
               COALESCE(
                 MIN(CASE WHEN is_system = 1 AND status = 'active' THEN id END),
                 MIN(CASE WHEN status = 'active' THEN id END)
               ) AS pick,
               MAX(is_default) AS has_default
          FROM tax_rates
         WHERE deleted_at IS NULL
         GROUP BY gym_id
      ) p ON p.pick = tr.id AND p.has_default = 0
       SET tr.is_default = 1
  `);

  await knex.raw(`
    UPDATE membership_plans mp
      JOIN (
        SELECT gym_id, MIN(id) AS id
          FROM tax_rates
         WHERE is_system = 1 AND deleted_at IS NULL
         GROUP BY gym_id
      ) s ON s.gym_id = mp.gym_id
       SET mp.tax_rate_id = s.id
     WHERE mp.tax_rate_id IS NULL
  `);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('tax_rates', 'is_default'))) return;
  await knex.raw(`
    ALTER TABLE tax_rates
      DROP INDEX tax_rates_one_default,
      DROP COLUMN default_gym_key,
      DROP COLUMN is_default
  `);
};
