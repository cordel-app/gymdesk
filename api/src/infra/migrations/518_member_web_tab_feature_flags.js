/**
 * #3731 stage 4 — the Members App's in-page tabs become child flags of the
 * Member Web section that gates their page:
 *
 * - My Bookings (`member_web.my_bookings`): Upcoming and Past;
 * - My Training (`member_web.my_products`): My Training Plan and Progress.
 *
 * My Products' Professional Services, Payments and Purchases are migration
 * 512's (#3728). Seeded enabled with INSERT IGNORE (migrations 512–517's
 * convention), so every member keeps the tabs they see today and a key a
 * database already holds keeps its value. The list is the Members App's
 * `lib/memberWebTabs.ts`; `member-web-tab-flags.unit.test.ts` fails the build
 * if a tab is declared there without being seeded.
 */
const KEYS = [
  'member_web.my_bookings.upcoming',
  'member_web.my_bookings.past',
  'member_web.my_products.plan',
  'member_web.my_products.progress',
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
