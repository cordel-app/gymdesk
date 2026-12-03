/**
 * #3832 — a Member is created at a physical Center or Online.
 *
 * `location_type` is `physical` (every existing Member: nothing changes) or
 * `online`. An Online Member holds no `member_centers` row and no Default
 * Center, and the sole-active-center fallback never gives them one. The
 * accepted set is the event location's (`api/src/domain/eventLocation.ts`),
 * judged for a Member by `api/src/domain/memberLocation.ts`; no CHECK, because
 * `ADD CONSTRAINT` rebuilds `members` (ALGORITHM=COPY) while `ADD COLUMN ...
 * DEFAULT` is instant.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('members', 'location_type'))) {
    await knex.raw(
      "ALTER TABLE members ADD COLUMN location_type VARCHAR(16) NOT NULL DEFAULT 'physical'",
    );
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('members', 'location_type')) {
    await knex.raw('ALTER TABLE members DROP COLUMN location_type');
  }
};
