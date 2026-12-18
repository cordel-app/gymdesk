/**
 * #4645 stage 3 — each Viewer grant is a period of its own.
 *
 * `family_viewer_grants` keeps one row per grant of the #4309 Viewer role: the family it
 * was granted in, the member, when it started (`granted_at`, UTC) and, once over, when it
 * ended (`revoked_at`, UTC). A Viewer reads the Family Owner's Purchases created on or
 * after the start of their open grant and the Billing Events the owner paid after it
 * (read by `memberFinancialReadScope()` in `api/family-add-rights.ts`, the rule being
 * `financialReadScope()` in `domain/familyViewer.ts`); a member holds at most one open grant
 * (generated `open_key` UNIQUE, as `family_members.owner_key` keeps one owner); revoking, becoming owner or
 * leaving the family closes the grant, and a new grant opens a new row, so it never
 * reaches back before itself. Closed rows are kept as the history of the periods.
 *
 * Written only by `api/family-viewer.ts` (`openViewerGrant()` / `closeViewerGrants()`),
 * called from `setFamilyViewer()` and from the family writers in `api/families.ts`.
 *
 * Backfill: every member who is a Viewer today (`is_viewer = 1 AND is_owner = 0`) gets an
 * open grant starting now. When their role was granted was never stored, so the period is
 * counted from this migration: the conservative choice, which shows no record of the
 * owner the issue's rule would not (#4645 "Decisions taken"). Idempotent: a member with
 * an open grant is skipped.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasTable('family_viewer_grants'))) {
    await knex.raw(`
      CREATE TABLE family_viewer_grants (
        id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
        gym_id      CHAR(36)     NOT NULL,
        family_id   INT UNSIGNED NOT NULL,
        member_id   INT UNSIGNED NOT NULL,
        granted_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        granted_by  VARCHAR(255) NULL,
        revoked_at  DATETIME     NULL,
        revoked_by  VARCHAR(255) NULL,
        open_key    INT UNSIGNED GENERATED ALWAYS AS (IF(revoked_at IS NULL, member_id, NULL)) VIRTUAL,
        PRIMARY KEY (id),
        UNIQUE KEY family_viewer_grants_one_open (open_key),
        KEY family_viewer_grants_member_index (member_id, revoked_at),
        KEY family_viewer_grants_family_index (family_id),
        KEY family_viewer_grants_gym_index (gym_id),
        CONSTRAINT family_viewer_grants_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT family_viewer_grants_family_fk FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE,
        CONSTRAINT family_viewer_grants_member_fk FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
  await knex.raw(`
    INSERT INTO family_viewer_grants (gym_id, family_id, member_id, granted_at, granted_by)
    SELECT fm.gym_id, fm.family_id, fm.member_id, UTC_TIMESTAMP(), 'System'
      FROM family_members fm
     WHERE fm.is_viewer = 1 AND fm.is_owner = 0
       AND NOT EXISTS (SELECT 1 FROM family_viewer_grants g
                        WHERE g.member_id = fm.member_id AND g.family_id = fm.family_id AND g.revoked_at IS NULL)`);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('family_viewer_grants');
};
