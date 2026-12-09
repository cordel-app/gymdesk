/**
 * #4152 — an Activity's **Buffer Time**: minutes reserved after each session,
 * not part of the class a member sees.
 *
 * `activity_types.buffer_minutes` is `NOT NULL DEFAULT 0`, so every existing
 * Activity keeps exactly its current behaviour (Total Reserved Time = Duration)
 * and no row needs a backfill. **Total Reserved Time** (Duration + Buffer Time)
 * is derived wherever it is used and never stored.
 *
 * No CHECK: `ADD CONSTRAINT` rebuilds the table under `ALGORITHM=COPY`; the
 * column is UNSIGNED and `parseBufferMinutesInput()`
 * (`api/src/domain/activityBuffer.ts`) is the one place a request's value is
 * judged. Placed after `duration_minutes`, the column is added INPLACE (online, no
 * COPY rebuild).
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('activity_types', 'buffer_minutes'))) {
    await knex.raw(
      `ALTER TABLE activity_types
         ADD COLUMN buffer_minutes INT UNSIGNED NOT NULL DEFAULT 0 AFTER duration_minutes`);
  }
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('activity_types', 'buffer_minutes'))) return;
  await knex.raw('ALTER TABLE activity_types DROP COLUMN buffer_minutes');
};
