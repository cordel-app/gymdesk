/**
 * #3731 stage 1 — the Calendar section's tabs are its child flags.
 *
 * The Calendar section (`calendar`) shows three tabs: Calendar, Activities and
 * Operating Hours. Calendar and Operating Hours were already `calendar.calendar`
 * and `calendar.operating_hours`; Activities was still gated by
 * `organization.activity_types`, the key it had when it was a sidebar entry of
 * Organization (#1749 moved it into the Calendar page as a tab). So turning the
 * Calendar section off did not block Activities, and the Feature Flags page
 * listed the tab under Organization.
 *
 * The row is renamed, migration 352's device: one row per key
 * (`feature_flags_feature_key_unique`), so this is an UPDATE and the
 * enabled/disabled choice and who last changed it travel with the key. If a
 * row for the new key already exists the old row is dropped rather than
 * violating the UNIQUE key; if neither exists the new key is seeded enabled
 * (migration 127's convention for a section that is already live).
 *
 * `calendar.operating_hours` is re-seeded with INSERT IGNORE so a database that
 * lost the row (migration 134 seeded it) still lists the tab.
 */
const OLD = 'organization.activity_types';
const NEW = 'calendar.activities';

exports.up = async (knex) => {
  const existing = await knex('feature_flags').where({ feature_key: NEW }).first();
  if (existing) {
    await knex('feature_flags').where({ feature_key: OLD }).del();
  } else {
    const updated = await knex('feature_flags').where({ feature_key: OLD }).update({ feature_key: NEW });
    if (!updated) {
      await knex.raw(
        'INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 1, UTC_TIMESTAMP())',
        [NEW],
      );
    }
  }
  await knex.raw(
    "INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES ('calendar.operating_hours', 1, UTC_TIMESTAMP())",
  );
};

exports.down = async (knex) => {
  await knex('feature_flags').where({ feature_key: NEW }).update({ feature_key: OLD });
};
