/**
 * #4192: a gym's Terms & Conditions URL, the page the Members App's payment
 * consent links to (#4191).
 *
 * Nullable and with no backfill: no URL is invented for an existing gym, which
 * holds NULL until an administrator enters one in Settings → Gym Settings (or
 * Cordel's Gym form). `POST /platform/gyms` requires it for a new gym; the rule
 * lives in `domain/gymTermsConditionsUrl.ts`, so there is no CHECK here
 * (`ADD CONSTRAINT` would rebuild `gyms` under ALGORITHM=COPY).
 */

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('gyms', 'terms_conditions_url'))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN terms_conditions_url VARCHAR(2048) NULL');
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('gyms', 'terms_conditions_url')) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN terms_conditions_url');
  }
};
