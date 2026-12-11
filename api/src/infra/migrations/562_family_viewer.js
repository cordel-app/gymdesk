/**
 * #4309 — the Viewer role of a Family member.
 *
 * `family_members.is_viewer` says the Family Owner gave this member read access to
 * the family's Payments and Purchases in the Members App. It is written only by
 * `PUT /me/family/members/:memberId/viewer` (the owner's own action, `api/family-viewer.ts`)
 * and cleared by the owner change in `api/families.ts` when the member becomes owner;
 * the owner's own row never reads as a Viewer (`isFamilyViewer()` in
 * `domain/familyViewer.ts` asks `is_viewer = 1 AND is_owner = 0`). It grants no purchase or
 * payment right: every write route keeps scoping to the caller as before.
 *
 * NOT NULL DEFAULT 0, so every existing member stays a plain member. No CHECK
 * (`ADD CONSTRAINT` would rebuild the table) and no backfill. A row deleted when a
 * member leaves a family takes the flag with it.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('family_members', 'is_viewer'))) {
    await knex.raw('ALTER TABLE family_members ADD COLUMN is_viewer TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT');
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('family_members', 'is_viewer')) {
    await knex.raw('ALTER TABLE family_members DROP COLUMN is_viewer');
  }
};
