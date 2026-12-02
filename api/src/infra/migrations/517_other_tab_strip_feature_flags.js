/**
 * #3731 stage 3 — the Admin's other gym-facing tab strips become child flags:
 *
 * - the Nutrition Library's Foods and Nutrition Goals tabs, under the item's
 *   existing `nutrition.nutrition_library`;
 * - Settings → Tax & Compliance, which had no flag at all, gets
 *   `system.tax_compliance` and one child per tab.
 *
 * Seeded enabled with INSERT IGNORE (migrations 515/516's convention), so every
 * gym keeps the tabs it sees today and a key a database already holds keeps its
 * value. The lists are the Admin's `LIBRARY_TABS` (`components/goalLibrary/goalProfile.ts`)
 * and `TAX_COMPLIANCE_TABS` (`app/[locale]/tax-compliance/taxComplianceView.ts`);
 * `nav-tab-feature-flags.unit.test.ts` fails the build if a tab is added there
 * without being seeded.
 */
const KEYS = [
  'nutrition.nutrition_library.foods',
  'nutrition.nutrition_library.nutrition_goals',
  'system.tax_compliance',
  'system.tax_compliance.profile',
  'system.tax_compliance.configuration',
  'system.tax_compliance.e_invoicing',
  'system.tax_compliance.credentials',
  'system.tax_compliance.history',
];

exports.up = async (knex) => {
  for (const key of KEYS) {
    await knex.raw(
      'INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 1, UTC_TIMESTAMP())',
      [key],
    );
  }
};

exports.down = async (knex) => {
  await knex('feature_flags').whereIn('feature_key', KEYS).del();
};
