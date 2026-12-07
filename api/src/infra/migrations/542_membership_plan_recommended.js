/**
 * #3991 — a Membership Plan staff recommend to members.
 *
 * `membership_plans.recommended` is a staff toggle (Plans → General) that the
 * Members App's plan catalogue (`GET /me/membership-plans`) reports so the
 * member's list of plans to choose shows a *Recommended* chip. It is a display
 * flag only: nothing prices, gates, orders or assigns from it.
 *
 * NOT NULL DEFAULT 0, so every existing plan and every plan created by a
 * client that does not name it is Off (the ticket's default). No CHECK, as
 * `products.mandatory` (#832): the router stores `? 1 : 0` after judging the
 * input, and `ADD CONSTRAINT` would rebuild the table under ALGORITHM=COPY.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('membership_plans', 'recommended'))) {
    await knex.raw(
      'ALTER TABLE membership_plans ADD COLUMN recommended TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT',
    );
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('membership_plans', 'recommended')) {
    await knex.raw('ALTER TABLE membership_plans DROP COLUMN recommended');
  }
};
