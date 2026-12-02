/**
 * #3731 stage 2 — every tab of the Member card is its own child flag of
 * `membership.members` (the Members navigation item).
 *
 * Seeded enabled with INSERT IGNORE (migration 515's convention for a section
 * that is already live), so every gym keeps the tabs it sees today and a key a
 * database already holds keeps its value. The list is the Admin's
 * `MEMBER_TABS` declaration (`apps/admin/src/app/[locale]/members/memberTabs.ts`);
 * `nav-tab-feature-flags.unit.test.ts` fails the build if a tab is added there
 * without being seeded here or in a later migration.
 */
const KEYS = [
  'membership.members.profile',
  'membership.members.family',
  'membership.members.products_services',
  'membership.members.bookings',
  'membership.members.professional_services',
  'membership.members.nutrition',
  'membership.members.personal_goals',
  'membership.members.training_plan',
  'membership.members.progress',
  'membership.members.payments',
  'membership.members.purchases',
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
