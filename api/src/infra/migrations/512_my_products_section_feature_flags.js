/**
 * #3728 — global Member Web flags for the three optional sections of the
 * Members App's My Products page: Professional Services, Payments and
 * Purchases.
 *
 * They are children of `member_web.my_membership`, the flag that gates the
 * My Products page (`/membership`), so the Feature Flags page nests them under
 * it and turning the parent off still hides the whole page (flags inherit from
 * their ancestors, `infra/featureFlags.ts`). Seeded **enabled**, migration 127's
 * convention for sections that are already live: nothing a member sees changes
 * until Cordel switches one off.
 */
const KEYS = [
  'member_web.my_membership.professional_services',
  'member_web.my_membership.payments',
  'member_web.my_membership.purchases',
];

exports.up = async (knex) => {
  for (const featureKey of KEYS) {
    await knex.raw(
      'INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 1, UTC_TIMESTAMP())',
      [featureKey],
    );
  }
};

exports.down = async (knex) => {
  await knex('feature_flags').whereIn('feature_key', KEYS).del();
};
