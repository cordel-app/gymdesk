/**
 * #3859 — the I/O half of the Clerk account link (`domain/memberAccountLink.ts` decides).
 *
 * The one writer of `member_account_links`: `createAccountLink()` (staff, from
 * `POST /members/:id/account-link`) supersedes the Member's open links and stores a new
 * one, and `redeemAccountLink()` (the signed-in account, from `POST /me/link/account-link`) links the
 * Member and stamps the link used, in one transaction under the link's row lock.
 */
import { db, type Tx } from '../infra/db';
import { BASE_LOCALE } from '../infra/locale';
import { toMemberPreferredLocale } from '../domain/memberPreferredLocale';
import {
  ACCOUNT_LINK_TTL_DAYS,
  buildAccountLinkUrl,
  generateAccountLinkToken,
  hashAccountLinkToken,
  judgeAccountLinkRedemption,
  type AccountLinkRefusal,
} from '../domain/memberAccountLink';

export interface CreatedAccountLink {
  url: string;
  email: string;
  created_at: string;
  expires_at: string;
}

/**
 * Stores a new link for the Member and supersedes every open one, in one transaction.
 * The caller has already checked the Member is unlinked and that a Clerk account
 * exists for the email. The secret is returned inside the URL and never stored.
 */
export async function createAccountLink(
  gymId: string,
  member: { id: number; email: string; preferred_locale?: unknown },
  actor: string | null,
): Promise<CreatedAccountLink> {
  const token = generateAccountLinkToken();
  const locale = toMemberPreferredLocale(member.preferred_locale) ?? BASE_LOCALE;
  const url = buildAccountLinkUrl(process.env.CORDEL_FITNESS_MEMBERS_URL ?? '', locale, gymId, token);
  const id = await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE member_account_links SET superseded_at = UTC_TIMESTAMP()
        WHERE gym_id = ? AND member_id = ? AND used_at IS NULL AND superseded_at IS NULL`,
      [gymId, member.id],
    );
    const { insertId } = await tx.query(
      `INSERT INTO member_account_links (gym_id, member_id, token_hash, email, expires_at, created_by)
       VALUES (?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ${ACCOUNT_LINK_TTL_DAYS} DAY, ?)`,
      [gymId, member.id, hashAccountLinkToken(token), member.email, actor],
    );
    return insertId as number;
  });
  const { rows } = await db.query<any>(
    'SELECT created_at, expires_at FROM member_account_links WHERE id = ?', [id]);
  return { url, email: member.email, created_at: rows[0].created_at, expires_at: rows[0].expires_at };
}

export interface AccountLinkHistory {
  /** When the latest link was created (the Clerk Invitation line's "Account link created"). */
  account_link_created_at: string | null;
  account_link_expires_at: string | null;
  /** When a link was last used to link the Member. */
  account_link_used_at: string | null;
}

export async function loadAccountLinkHistory(gymId: string, memberId: number | string): Promise<AccountLinkHistory> {
  const { rows } = await db.query<any>(
    `SELECT
       (SELECT created_at FROM member_account_links WHERE gym_id = ? AND member_id = ? ORDER BY id DESC LIMIT 1) AS created_at,
       (SELECT expires_at FROM member_account_links WHERE gym_id = ? AND member_id = ? ORDER BY id DESC LIMIT 1) AS expires_at,
       (SELECT MAX(used_at) FROM member_account_links WHERE gym_id = ? AND member_id = ?) AS used_at`,
    [gymId, memberId, gymId, memberId, gymId, memberId],
  );
  return {
    account_link_created_at: rows[0]?.created_at ?? null,
    account_link_expires_at: rows[0]?.expires_at ?? null,
    account_link_used_at: rows[0]?.used_at ?? null,
  };
}

export type RedemptionResult =
  | { ok: true; memberId: number; already_linked: boolean }
  | { ok: false; refusal: AccountLinkRefusal | 'clerk_account_linked_elsewhere' };

/**
 * Links the Member the link names to the signed-in Clerk account, when
 * `judgeAccountLinkRedemption()` allows it. The caller has checked the account is not a
 * staff login in the gym. Locks the link, then the Member.
 */
export async function redeemAccountLink(
  gymId: string,
  token: string,
  callerUserId: string,
  callerVerifiedEmails: string[],
): Promise<RedemptionResult> {
  try {
    return await db.transaction(async (tx: Tx) => {
      const { rows: links } = await tx.query<any>(
        `SELECT id, member_id, email,
                expires_at <= UTC_TIMESTAMP() AS expired,
                superseded_at IS NOT NULL AS superseded,
                used_at IS NOT NULL AS used
           FROM member_account_links
          WHERE token_hash = ? AND gym_id = ?
          FOR UPDATE`,
        [hashAccountLinkToken(token), gymId],
      );
      const link = links[0];
      const { rows: members } = link
        ? await tx.query<any>(
          'SELECT id, email, clerk_user_id, deleted_at FROM members WHERE id = ? AND gym_id = ? FOR UPDATE',
          [link.member_id, gymId],
        )
        : { rows: [] as any[] };
      const member = members[0];
      const verdict = judgeAccountLinkRedemption({
        link: link ? { email: link.email, expired: !!link.expired, superseded: !!link.superseded, used: !!link.used } : null,
        member: member ? { email: member.email, clerk_user_id: member.clerk_user_id, deleted: member.deleted_at != null } : null,
        callerUserId,
        callerVerifiedEmails,
      });
      if (!verdict.ok) return verdict;
      if (verdict.already_linked) return { ok: true, memberId: member.id, already_linked: true };

      await tx.query(
        // #4451 stage 3: the Member's First / Last Name is owed to the newly linked Clerk user.
        `UPDATE members SET clerk_user_id = ?, invitation_id = NULL, enrolled_at = COALESCE(enrolled_at, UTC_TIMESTAMP()),
                clerk_name_sync_pending = 1
          WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL`,
        [callerUserId, member.id, gymId],
      );
      await tx.query(
        `INSERT IGNORE INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'member')`,
        [callerUserId, gymId],
      );
      await tx.query(
        'UPDATE member_account_links SET used_at = UTC_TIMESTAMP(), used_by_clerk_user_id = ? WHERE id = ?',
        [callerUserId, link.id],
      );
      return { ok: true, memberId: member.id, already_linked: false };
    });
  } catch (err: any) {
    // `members.clerk_user_id` is unique: this account already belongs to another Member.
    if (err?.code === 'ER_DUP_ENTRY') return { ok: false, refusal: 'clerk_account_linked_elsewhere' };
    throw err;
  }
}
