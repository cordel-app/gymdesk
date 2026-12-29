import { localizeCatalogueNames } from './catalogue-names';
import { memberInviteMetadata } from '../domain/memberInviteTarget';
import { listItems, resolveInviteConflict } from '../domain/clerkInviteConflict';
import {
  listPendingInvitations, lookupClerkInvitation, resendClerkInvitation, resendWarning, revokeInvitations,
} from '../infra/clerk-invitation-resend';
import {
  reconcileMemberInvitation,
  type ClerkInvitationLookup, type ReconciledInvitation,
} from '../domain/memberInvitationState';
import { createSoloFamily } from './family-membership';
import {
  assignStaff, assignedStaffByMember, loadAssignableStaff, membersWithStaff, parseAssignedStaffIds,
  replaceAssignedStaff, setPermanent, staffOfMember, unassignStaff,
} from './member-assigned-staff';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { activeCenterState } from '../infra/centerContext';
import { parseMemberCreationLocation } from '../domain/memberLocation';
import { STAFF_MEMBER_REQUIRED_FIELDS } from '../domain/memberProfileCompletion';
import { actsAsSuperadmin, getTenantContext, requireRole, requireModuleWrite, requireFeatureWrite } from '../infra/tenantContext';
import { memberScope } from '../infra/memberScope';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { recordNotifications } from '../infra/notifications';
import { parseCommunicationInput, communicationPayloadFields, MEMBER_COMMUNICATIONS_FEATURE } from '../domain/staffCommunication';
import { loadCommunicationSender } from './communication-sender';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { deriveAccessRights } from '../domain/memberAccessRights';
import { handleDupEntry } from '../infra/db-helpers';
import type { RoleSet } from '../infra/permissions';
import { canSeeMemberIdentity, visibleMember } from '../domain/personalDataFields';
import {
  HEALTH_NOTES_FEATURE, canSeeMemberHealthNotes, healthNotesAudit, maskHealthNotes, parseHealthNotes,
} from '../domain/memberHealthNotes';
import { validateDocumentId, maskDocumentId } from '../domain/documentId';
import {
  documentMatchSql, protectedColumns, readPeople, readPerson, setProtectedSql, storeNewPersonFields,
} from '../infra/personal-data';
import { ClerkLoginRemovalError, removeLoginIfUnlinked } from './member-login-removal';
import { memberPaymentStatusSql } from '../domain/memberPaymentStatus';
import { memberPlanLeaveDateSql } from '../domain/memberLeaveDate';
import { latestEnrollmentStatusSql } from '../domain/memberEnrollment';
import { isNewMemberStatus, newMemberStatusByMember } from './new-member-eligibility';
import { loadMemberProductLists, withProductConfiguration } from './member-product-promotions';
import { expireCarts } from './cart-expiry';
import { loadMemberTabCounts } from './member-tab-counts';
import { createAccountLink, loadAccountLinkHistory } from './member-account-links';
import { gymDefaultMemberLocale } from './gym-localization';
import { newMemberPreferredLocale } from '../domain/memberPreferredLocale';
import { memberNameColumns, parseMemberNameInput, storedMemberName } from '../domain/memberName';
import { reconcileMemberClerkName } from '../infra/clerk-name-sync';
// A Member's profile image (#1374): the key and the bytes are
// `domain/memberImages.ts`'s, the upload, the clear and the sweep are
// `member-image-storage.ts`'s, shared with the Member's own routes (#1375).
// This router owns the `:id`, the permission and the audit.
import {
  type MemberImageRow,
  MEMBER_IMAGE_COLUMNS,
  STORAGE_NOT_INITIALIZED,
  clearMemberImage,
  gymStorageFolderPrefix,
  isMemberImageRefusal,
  memberImageBodyParser,
  memberImageUploadRateLimit,
  parseMemberImageRequest,
  storeMemberImage,
} from './member-image-storage';

/**
 * #513: never write the raw nif_nie_passport value into audit_logs — mask it
 * first. #4786: `health_notes` is left out altogether; the writers of that field
 * say that it changed (`healthNotesAudit()`), never what it holds. The rest of the
 * row is left as-is (recordAudit dumps previous/next verbatim).
 */
function forAudit<T extends { nif_nie_passport?: string | null; live_email?: string | null; health_notes?: string | null }>(stored: T): T {
  if (!stored) return stored;
  // #4783: `live_email` is a generated copy of `email`, never a value of its own.
  const { live_email: _copy, health_notes: _health, ...rest } = stored;
  const row = rest as T;
  if (row.nif_nie_passport == null) return row;
  return { ...row, nif_nie_passport: maskDocumentId(row.nif_nie_passport) };
}

/**
 * #4786: the `health_notes` of a create or edit body. `undefined` when the body does not carry
 * the field, so what is stored stays; a reader who does not receive it cannot write it either.
 */
function healthNotesInput(body: any, roles: RoleSet):
  { value: string | null | undefined } | { status: number; body: { error: string; code?: string } } {
  if (body?.health_notes === undefined) return { value: undefined };
  if (!canSeeMemberHealthNotes(roles)) {
    return { status: 403, body: { error: 'You cannot edit the health notes', code: 'field_not_available' } };
  }
  const parsed = parseHealthNotes(body.health_notes);
  return parsed.ok ? { value: parsed.value } : { status: 400, body: { error: parsed.error } };
}

/**
 * #59: resolve a member's center assignment for creation. Mirrors
 * resolveCenterId's fallback (explicit ids > the gym's sole active center),
 * but returns the full set + default. A gym with no active center (#4086)
 * gives the member none.
 */
async function resolveMemberCenters(
  gymId: string,
  centerIds: unknown,
  defaultCenterId: unknown,
): Promise<{ ids: number[]; defaultId: number | null } | { error: string }> {
  // #2381: the form sends only the Default Center; it is then the one assignment.
  if (!(Array.isArray(centerIds) && centerIds.length > 0) && Number(defaultCenterId)) {
    centerIds = [Number(defaultCenterId)];
  }
  if (Array.isArray(centerIds) && centerIds.length > 0) {
    const ids = centerIds.map((id) => Number(id));
    const defaultId = Number(defaultCenterId);
    if (!defaultId || !ids.includes(defaultId)) {
      return { error: 'default_center_id must be one of center_ids' };
    }
    const { rows } = await db.query(
      `SELECT id FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
      [gymId, ...ids],
    );
    if (rows.length !== new Set(ids).size) return { error: 'One or more center_ids are invalid for this gym' };
    return { ids, defaultId };
  }
  const state = await activeCenterState(gymId);
  if (state.kind === 'sole') return { ids: [state.id], defaultId: state.id };
  // #4086: a gym with no active Center creates its Members with none, as Staff
  // are (#440) — the sole-active-center read fallback covers them once one exists.
  if (state.kind === 'none') return { ids: [], defaultId: null };
  return { error: 'default_center_id is required as the gym has more than one center' };
}

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

export const membersRouter = Router();

membersRouter.get('/', async (req, res) => {
  const { gymId, roles } = getTenantContext(req);
  const centerId = req.query.centerId ? Number(req.query.centerId) : null;
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : null;
  const nifNiePassportFilter = typeof req.query.nif_nie_passport === 'string' ? req.query.nif_nie_passport.trim() : null;
  // #4781: a filter on a field the reader does not receive would answer what it holds.
  if (nifNiePassportFilter && !canSeeMemberIdentity(roles)) {
    return res.status(403).json({ error: 'You cannot filter by document number', code: 'field_not_available' });
  }
  const paymentStatusFilter = typeof req.query.payment_status === 'string' ? req.query.payment_status : null;
  const enrollmentStatusFilter = typeof req.query.enrollment_status === 'string' ? req.query.enrollment_status : null;
  // #2551: Access Rights is derived on read (domain/memberAccessRights.ts), so it is
  // filtered on the derived value after the rows are read, never in SQL.
  const accessRightsFilter = typeof req.query.access_rights === 'string' ? req.query.access_rights : null;
  if (accessRightsFilter && !['granted', 'to_be_reviewed', 'revoked'].includes(accessRightsFilter)) {
    return res.status(400).json({ error: 'Invalid access_rights' });
  }
  const joins: string[] = [];
  // #4787: a trainer or nutritionist limited to their Members lists only those.
  const where: string[] = ['m.deleted_at IS NULL', 'm.gym_id = ?', memberScope(getTenantContext(req))('m.id')];
  const params: any[] = [gymId];
  if (centerId) {
    joins.push('JOIN member_centers mc ON mc.member_id = m.id AND mc.center_id = ? AND mc.deleted_at IS NULL');
    params.unshift(centerId);
  }
  if (q) {
    where.push('(m.name LIKE ? OR m.email LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  // #4784: the complete number, ignoring case and spaces — never validated as a document (#515).
  if (nifNiePassportFilter) {
    const match = documentMatchSql('member', 'm', gymId, nifNiePassportFilter);
    where.push(match.sql);
    params.push(...match.params);
  }
  // #1367: the Home dashboard's "Welcome new members" task links here with
  // `welcomed=false`; it is the same predicate the task counts (welcomed_at IS NULL).
  if (req.query.welcomed === 'false') where.push('m.welcomed_at IS NULL');
  else if (req.query.welcomed === 'true') where.push('m.welcomed_at IS NOT NULL');
  // enrollment_status filter: applied as HAVING since it's a subquery alias
  const having: string[] = [];
  if (paymentStatusFilter) {
    having.push('payment_status = ?');
    params.push(paymentStatusFilter);
  }
  if (enrollmentStatusFilter) {
    having.push('enrollment_status = ?');
    params.push(enrollmentStatusFilter);
  }
  // With the access filter the LIMIT must apply after it, so it is applied below.
  const limitClause = q && !accessRightsFilter ? 'LIMIT 20' : '';
  const havingClause = having.length ? `HAVING ${having.join(' AND ')}` : '';
  const { rows } = await db.query(
    `SELECT m.*,
            CASE
              WHEN m.clerk_user_id IS NOT NULL THEN 'active'
              WHEN m.invitation_id IS NOT NULL THEN 'invited'
              ELSE 'not_enrolled'
            END AS account_status,
            ${latestEnrollmentStatusSql('m')} AS enrollment_status,
            -- #640: a Membership covering two people or a family bills once,
            -- against its owner, so a covered member's payment status has to
            -- follow the transactions of any Membership they are covered by —
            -- not only the ones raised against them personally. Without the
            -- join through the coverage (ASSIGNMENT_BENEFICIARIES) a failed (or retried, or
            -- manually settled) charge would move the owner's status and leave
            -- everyone else on the same plan reading as if nothing happened.
            -- #788: a card replacement is a payment_requests row with no money
            -- in it, so the latest one must not become the member's payment
            -- status — a pending verification would read as an unpaid fee.
            -- #1235: the aggregate of every billable concept (each Assigned Plan
            -- and each Product bought on its own), worst status wins — one
            -- implementation, domain/memberPaymentStatus.ts.
            ${memberPaymentStatusSql('m')} AS payment_status
     FROM members m
     ${joins.join(' ')}
     WHERE ${where.join(' AND ')}
     ${havingClause}
     ORDER BY m.name ASC
     ${limitClause}`,
    params,
  );
  // #927: the Member's `New Member` status — derived, never stored, so it
  // tracks the Membership history and the passing of the 6-month window with
  // no writer at all. One query for the whole page (never one per row), and
  // the same pure rule the Promotion apply paths run, so the badge this list
  // shows can never disagree with what a new-members-only Promotion enforces
  // (§5). The Member Profile reads the very same field off this row.
  const newMemberFlags = await newMemberStatusByMember(db, gymId, rows.map((r: any) => Number(r.id)));
  const assignedStaff = await assignedStaffByMember(gymId, rows.map((r: any) => Number(r.id)));
  const shaped = readPeople('member', rows).map((r: any) => visibleMember({
    ...r,
    assigned_staff: assignedStaff.get(Number(r.id)) ?? [],
    is_new_member: newMemberFlags.get(Number(r.id)) ?? true,
    access_rights_stored: r.access_rights,
    access_rights: deriveAccessRights(r.access_rights, r.payment_status),
  }, roles));
  const filtered = accessRightsFilter ? shaped.filter((r: any) => r.access_rights === accessRightsFilter) : shaped;
  res.json(q && accessRightsFilter ? filtered.slice(0, 20) : filtered);
});

membersRouter.get('/count', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT COUNT(*) AS count FROM members m WHERE m.deleted_at IS NULL AND m.gym_id = ? AND ${memberScope(getTenantContext(req))('m.id')}`,
    [gymId],
  );
  res.json({ count: Number(rows[0].count) });
});

/** #4787: who can be assigned. Read by every role that opens Members, since each may assign (#4840). */
membersRouter.get('/assigned-staff-options', async (req, res, next) => {
  try { res.json(await loadAssignableStaff(getTenantContext(req).gymId)); } catch (err) { next(err); }
});

/** #4840: Members → Assigned Staff. */
membersRouter.get('/assigned-staff', requireFeatureEnabled('membership.members.assigned_staff'), async (req, res, next) => {
  try { res.json({ items: await membersWithStaff(req) }); } catch (err) { next(err); }
});

/**
 * #4840: one Member's assigned staff. Whoever opens the Member may assign; removing and the
 * Permanent mark are for the roles that write Members. Every write answers the Member's list.
 */
const assignmentRoute = (status: number, write?: (req: Request, memberId: number, staffId: number) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const memberId = Number(req.params.id);
      const staffId = Number(req.params.staffId ?? req.body?.staff_id);
      if (!Number.isInteger(memberId) || (write && !Number.isInteger(staffId))) {
        return res.status(400).json({ error: 'Invalid id' });
      }
      const { gymId } = getTenantContext(req);
      const { rows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId]);
      if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });
      await write?.(req, memberId, staffId);
      res.status(status).json({ items: await staffOfMember(req, memberId) });
    } catch (err: any) {
      if (err.status && err.code) return res.status(err.status).json({ error: err.message, code: err.code });
      next(err);
    }
  };
/** An optional or required boolean of the body; anything else is refused, never coerced. */
const permanentBody = (required: boolean) => (req: Request, res: Response, next: NextFunction) => {
  const value = req.body?.is_permanent;
  if (typeof value === 'boolean' || (!required && value === undefined)) return next();
  res.status(400).json({ error: 'is_permanent must be a boolean' });
};
membersRouter.get('/:id/assigned-staff', assignmentRoute(200));
membersRouter.post('/:id/assigned-staff', permanentBody(false), (req, res, next) => {
  if (req.body?.is_permanent === true) return requireModuleWrite('MEMBERS')(req, res, next);
  next();
}, assignmentRoute(201, (req, memberId, staffId) => assignStaff(req, memberId, staffId, req.body?.is_permanent === true)));
membersRouter.put('/:id/assigned-staff/:staffId', requireModuleWrite('MEMBERS'), permanentBody(true),
  assignmentRoute(200, (req, memberId, staffId) => setPermanent(req, memberId, staffId, req.body.is_permanent)));
membersRouter.delete('/:id/assigned-staff/:staffId', requireModuleWrite('MEMBERS'), assignmentRoute(200, unassignStaff));

/** The Member's stored row with the staff assigned to them, as the writes answer it. */
async function withAssignedStaff<T extends { id: number }>(gymId: string, row: T) {
  return { ...row, assigned_staff: (await assignedStaffByMember(gymId, [Number(row.id)])).get(Number(row.id)) ?? [] };
}

/**
 * One Member as `GET /:id` answers it — the row plus the three calculated
 * fields — so the image routes below return exactly the shape the page already
 * holds for the row (#800: `⋮ → Edit` seeds its form from the list row, and the
 * image control hands the page the row that came back).
 */
async function loadMemberDetail(gymId: string, id: number | string): Promise<Record<string, any> | null> {
  const { rows } = await db.query(
    `SELECT m.*
     FROM members m
     WHERE m.id = ? AND m.gym_id = ? AND m.deleted_at IS NULL`,
    [id, gymId],
  );
  if (!rows[0]) return null;
  // #927 §5: the same calculated status as the list, from the same rule — a
  // second reader of a Member must not be able to answer it differently.
  const isNewMember = await isNewMemberStatus(db, gymId, Number(rows[0].id));
  const { rows: ps } = await db.query(
    `SELECT ${memberPaymentStatusSql('m')} AS payment_status,
            ${latestEnrollmentStatusSql('m')} AS enrollment_status,
            ${memberPlanLeaveDateSql('m')} AS leave_date
       FROM members m WHERE m.id = ? AND m.gym_id = ?`,
    [rows[0].id, gymId],
  );
  const paymentStatus = ps[0]?.payment_status ?? null;
  return {
    ...(await withAssignedStaff(gymId, readPerson('member', rows[0] as { id: number }))),
    // #3281: the header's Membership Plan Status, from the list's own rule.
    enrollment_status: ps[0]?.enrollment_status ?? null,
    // #4281: the last day the Member was a member, derived from their plans (null while they still are).
    leave_date: ps[0]?.leave_date ?? null,
    is_new_member: isNewMember,
    payment_status: paymentStatus,
    access_rights_stored: rows[0].access_rights,
    access_rights: deriveAccessRights(rows[0].access_rights, paymentStatus),
  };
}

// GET /:id/tab-counts — #2182: the badges beside the Member card's tabs.
membersRouter.get('/:id/tab-counts', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, roles: role } = ctx;
  try {
    const { rows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [req.params.id, gymId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });
    res.json(await loadMemberTabCounts(gymId, Number(req.params.id), role, actsAsSuperadmin(ctx)));
  } catch (err) { next(err); }
});

membersRouter.get('/:id', async (req, res) => {
  const { gymId, roles } = getTenantContext(req);
  const member = await loadMemberDetail(gymId, req.params.id);
  if (!member) return res.status(404).json({ error: 'Member not found' });
  res.json(visibleMember(member, roles));
});

/**
 * #1238 — grant / revoke access. Persists the Member's Access Rights and
 * nothing else: no membership or payment row is touched, and nothing is gated.
 */
for (const [action, value] of [['grant', 'granted'], ['revoke', 'revoked']] as const) {
  membersRouter.post(`/:id/access/${action}`, requireModuleWrite('MEMBERS'), async (req, res, next) => {
    const tenantCtx = getTenantContext(req);
    const { gymId } = tenantCtx;
    try {
      const { rows } = await db.query(
        'SELECT id, access_rights FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
        [req.params.id, gymId],
      );
      if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
      const previous = rows[0].access_rights;
      if (previous !== value) {
        await db.query(
          'UPDATE members SET access_rights = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
          [value, resolveRequestActor(tenantCtx), rows[0].id, gymId],
        );
        recordAudit(req, {
          action: `access_${action}`, entityType: 'member', entityId: rows[0].id,
          previous: { access_rights: previous }, next: { access_rights: value },
        });
      }
      res.json({ access_rights_stored: value });
    } catch (err) {
      next(err);
    }
  });
}

/**
 * #1118 §12 — the **Products & Services** this Member has bought, as the Admin
 * side of their card reads them.
 *
 * Registered before `/:id/clerk-status` only for readability; `/:id/products`
 * cannot collide with `/:id` either way. It is a read of `member_products_oneoff_snapshot` and
 * its application snapshot and nothing else — in particular it joins neither
 * `products` nor `promotions`, because §13 is explicit that the Admin "should
 * not dynamically resolve the current Promotion configuration to determine what
 * was applied historically", and migration 228's own header says the same about
 * the Product. Every column is the purchase's own frozen copy (#635 §16).
 *
 * It is behind no second feature flag: the section it feeds is part of the
 * Member card, which is already `membership.members` + module `MEMBERS`, and a
 * gym that has since switched Products off still has to be able to see what its
 * members were charged.
 */
membersRouter.get('/:id/products', localizeCatalogueNames(), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number(req.params.id);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ error: 'Invalid id' });
  }
  try {
    const { rows } = await db.query(
      'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [memberId, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
    // #3274: a cart past its two hours is expired (as a whole) before its items can be listed.
    await expireCarts({ gymId, ownerMemberId: memberId });
    // #3847: the current list and the Past Products, each row in exactly one of them.
    const lists = await loadMemberProductLists(gymId, memberId);
    res.json({
      items: await withProductConfiguration(gymId, lists.items),
      past_items: await withProductConfiguration(gymId, lists.past_items),
    });
  } catch (err) {
    next(err);
  }
});

membersRouter.get('/:id/clerk-status', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<any>(
    'SELECT clerk_user_id, invitation_id, invited_at, enrolled_at FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Member not found' });

  let { invited_at } = rows[0];
  const { clerk_user_id, invitation_id, enrolled_at } = rows[0];
  // #2183: an unlinked member whose email already has a Clerk account is reported, read-only;
  // linking stays /me/link's job. #2680: Clerk is the source of truth for whether an
  // invitation is pending — a pending one the row does not store is stored, a stored one
  // Clerk no longer holds as pending is cleared — and a lookup failure changes nothing.
  const { rows: er } = await db.query<any>(
    'SELECT email FROM members WHERE id = ? AND gym_id = ?', [req.params.id, gymId]);
  const lookup = clerk_user_id ? null : await safeInvitationLookup(er[0]?.email ?? null);
  const reconciled = reconcileMemberInvitation({ linked: !!clerk_user_id, storedInvitationId: invitation_id, lookup });
  if (await applyInvitationReconciliation(gymId, String(req.params.id), invitation_id, reconciled, 'System')) {
    const { rows: ir } = await db.query<any>('SELECT invited_at FROM members WHERE id = ?', [req.params.id]);
    invited_at = ir[0]?.invited_at ?? invited_at;
  }
  const accountExists = !!lookup?.accountExists;
  const pendingInvitation = reconciled.state === 'invitation_pending';
  // #1234: the dates are history, reported as stored and independent of the status.
  // #1295: `enrolled` is the stored link itself (what #1234 defines it as), reported in
  // every branch below because the card passes this whole response to
  // `clerkStatusLine()`, which reads `enrolled` — it was missing, so every member read
  // "Not enrolled" beside an Active badge.
  // #1574: whether a reusable payment token is stored, from `payment_methods` itself
  // (never from payment history). Only the boolean leaves the API.
  // #4127: off-session (Gymdesk-initiated) charges need the token **and** the MONEI
  // sequence id, the pair the nightly run asks for (`decideScheduledEventCharge()`);
  // only the derived boolean leaves the API, never either credential.
  const { rows: tokenRows } = await db.query<any>(
    `SELECT (sequence_id IS NOT NULL AND sequence_id <> '') AS recurring
       FROM payment_methods
      WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND payment_token <> ''
      ORDER BY recurring DESC LIMIT 1`,
    [gymId, req.params.id],
  );
  // #4451 stage 3: staff opening a linked Member retries a Clerk name sync that failed.
  const nameSync = clerk_user_id ? await reconcileMemberClerkName(gymId, String(req.params.id)) : 'none';
  const dates = {
    has_payment_token: !!tokenRows[0],
    recurring_payments_enabled: !!Number(tokenRows[0]?.recurring ?? 0),
    invited_at: invited_at ?? null,
    enrolled_at: enrolled_at ?? null,
    has_pending_invitation: pendingInvitation,
    enrolled: !!clerk_user_id,
    account_exists: accountExists,
    invitation_state: reconciled.state,
    // #4451 stage 3: for a linked Member, true while Clerk has not confirmed their First / Last Name.
    ...(clerk_user_id ? { clerk_name_sync_pending: nameSync === 'pending' } : {}),
    // #3859: the Clerk account links staff created, as history (never the secret).
    ...(await loadAccountLinkHistory(gymId, String(req.params.id))),
  };

  if (!clerk_user_id) {
    return res.json({ status: pendingInvitation ? 'invited' : 'not_enrolled', userId: null, ...dates });
  }

  try {
    const user = await clerkClient.users.getUser(clerk_user_id);
    const status = user.banned || user.locked ? 'suspended' : 'active';
    return res.json({ status, userId: clerk_user_id, ...dates });
  } catch (err: any) {
    if (err.status === 404) return res.json({ status: 'error', userId: clerk_user_id, ...dates });
    next(err);
  }
});

membersRouter.post('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const {
    email, phone, center_ids, default_center_id, nif_nie_passport,
    date_of_birth, gender, address, emergency_contact, notes, welcomed,
  } = req.body;
  // #4451: First Name + Last Name (a legacy `name` is split by the migration rule).
  const parsedName = parseMemberNameInput(req.body ?? {});
  if (parsedName.kind === 'error') return res.status(400).json({ error: parsedName.error });
  if (parsedName.kind === 'absent' || !email) {
    return res.status(400).json({ error: `${STAFF_MEMBER_REQUIRED_FIELDS.join(' and ')} are required` });
  }
  const nameColumns = memberNameColumns(parsedName.value);
  // #4026: the Add form carries the whole Profile, Welcomed included; absent is not welcomed.
  if (welcomed !== undefined && typeof welcomed !== 'boolean') {
    return res.status(400).json({ error: 'welcomed must be a boolean' });
  }

  // #3832: an Online Member is created with no center at all.
  const location = parseMemberCreationLocation(req.body ?? {});
  if ('error' in location) return res.status(400).json({ error: location.error });
  const centers = location.value === 'online'
    ? { ids: [] as number[], defaultId: null as number | null }
    : await resolveMemberCenters(gymId, center_ids, default_center_id);
  if ('error' in centers) return res.status(400).json({ error: centers.error });

  const docCheck = validateDocumentId(nif_nie_passport);
  if (!docCheck.valid) return res.status(400).json({ error: docCheck.message });

  const health = healthNotesInput(req.body, tenantCtx.roles);
  if ('status' in health) return res.status(health.status).json(health.body);
  const assigned = parseAssignedStaffIds(req.body);
  if ('error' in assigned) return res.status(400).json({ error: assigned.error });

  // #4218: an explicit language wins; otherwise the gym's Default Language.
  const language = newMemberPreferredLocale(req.body, await gymDefaultMemberLocale(db, gymId));
  if (language.error) return res.status(400).json({ error: language.error });

  try {
    const insertId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO members (name, first_name, last_name, email, phone, gym_id, created_by, location_type,
                              date_of_birth, gender, address, emergency_contact, preferred_locale, welcomed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${welcomed === true ? 'UTC_TIMESTAMP()' : 'NULL'})`,
        [
          nameColumns.name, nameColumns.first_name, nameColumns.last_name, email, phone ?? null, gymId, resolveRequestActor(tenantCtx), location.value,
          date_of_birth || null, gender || null, address || null, emergency_contact || null,
          language.locale,
        ],
      );
      await storeNewPersonFields(tx, { kind: 'member', gymId, id: Number(insertId) }, {
        document: docCheck.normalized, notes: notes || null, health_notes: health.value ?? null,
      });
      // #2670: every Member belongs to a Family — a new one owns a family of their own.
      await createSoloFamily(tx, gymId, insertId, nameColumns.name, resolveRequestActor(tenantCtx));
      for (const centerId of centers.ids) {
        await tx.query(
          `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at, created_by)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
          [gymId, insertId, centerId, centerId === centers.defaultId, resolveRequestActor(tenantCtx)],
        );
      }
      if (assigned.ids) await replaceAssignedStaff(tx, req, { id: Number(insertId), name: nameColumns.name }, assigned.ids);
      return insertId;
    });
    const { rows } = await db.query('SELECT * FROM members WHERE id = ?', [insertId]);
    const created = await withAssignedStaff(gymId, readPerson('member', rows[0]));
    recordAudit(req, { action: 'create', entityType: 'member', entityId: insertId, next: {
      ...forAudit(created),
      ...(created.health_notes ? { health_notes: maskHealthNotes(created.health_notes) } : {}),
    } });
    res.status(201).json(visibleMember(created, tenantCtx.roles));
  } catch (err: any) {
    if (err.code === 'staff_not_assignable') return res.status(400).json({ error: err.message, code: err.code });
    handleDupEntry(err, res, next, 'A member with this email already exists.');
  }
});

membersRouter.put('/:id', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  // email is intentionally excluded — Clerk sync is out of scope (#346 §5.1)
  const { phone, date_of_birth, gender, address, emergency_contact, notes, nif_nie_passport } = req.body;

  const docCheck = validateDocumentId(nif_nie_passport);
  if (!docCheck.valid) return res.status(400).json({ error: docCheck.message });
  const health = healthNotesInput(req.body, tenantCtx.roles);
  if ('status' in health) return res.status(health.status).json(health.body);
  const assigned = parseAssignedStaffIds(req.body);
  if ('error' in assigned) return res.status(400).json({ error: assigned.error });

  try {
    // #4451: a field the body does not mention keeps what is stored; the three
    // name columns are always written together, so `name` never drifts.
    const { rows: current } = await db.query(
      `SELECT id, gym_id, name, first_name, last_name, nif_nie_passport, notes, health_notes
         FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (current.length === 0) return res.status(404).json({ error: 'Member not found' });
    const parsedName = parseMemberNameInput(req.body ?? {}, storedMemberName(current[0]));
    if (parsedName.kind === 'error') return res.status(400).json({ error: parsedName.error });
    const nameColumns = parsedName.kind === 'set' ? memberNameColumns(parsedName.value) : null;
    const protectedSet = setProtectedSql(protectedColumns(
      { kind: 'member', gymId, id: Number(current[0].id) }, {
        document: docCheck.normalized, notes,
        ...(health.value === undefined ? {} : { health_notes: health.value }),
      }, { stored: current[0] }));

    const rowCount = await db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE members SET
          name              = COALESCE(?, name),
          first_name        = IF(?, ?, first_name),
          last_name         = IF(?, ?, last_name),
          clerk_name_sync_pending = IF(? AND clerk_user_id IS NOT NULL, 1, clerk_name_sync_pending),
          phone             = ?,
          date_of_birth     = ?,
          gender            = ?,
          address           = ?,
          emergency_contact = ?,
          modified_at       = UTC_TIMESTAMP(),
          modified_by       = ?${protectedSet.sql}
         WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
        [
          nameColumns?.name ?? null,
          nameColumns !== null, nameColumns?.first_name ?? null,
          nameColumns !== null, nameColumns?.last_name ?? null,
          nameColumns !== null,
          phone ?? null,
          date_of_birth ?? null,
          gender ?? null,
          address ?? null,
          emergency_contact ?? null,
          resolveRequestActor(tenantCtx),
          ...protectedSet.params,
          req.params.id, gymId,
        ],
      );
      if (rowCount > 0 && assigned.ids) {
        await replaceAssignedStaff(tx, req, {
          id: Number(current[0].id), name: nameColumns?.name ?? current[0].name,
        }, assigned.ids);
      }
      return rowCount;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Member not found' });
    // #4451 stage 3: a linked Member's name reaches their Clerk user — after the save
    // has committed, never failing it (a Clerk failure stays pending and is retried).
    await reconcileMemberClerkName(gymId, String(req.params.id));
    const { rows } = await db.query(
      'SELECT * FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    const updated = await withAssignedStaff(gymId, readPerson('member', rows[0]));
    const healthAudit = health.value === undefined ? null
      : healthNotesAudit(readPerson('member', current[0]).health_notes, updated.health_notes);
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: req.params.id,
      previous: healthAudit?.previous, next: { ...forAudit(updated), ...healthAudit?.next },
    });
    res.json(visibleMember(updated, tenantCtx.roles));
  } catch (err: any) {
    if (err.code === 'staff_not_assignable') return res.status(400).json({ error: err.message, code: err.code });
    handleDupEntry(err, res, next, 'A member with this email already exists.');
  }
});

/**
 * PUT /members/:id/health-notes — #4786. The one field of a Member's record a Personal Trainer
 * or a Nutritionist writes: `{ health_notes: string | null }`. A route of its own because
 * `PUT /:id` writes the whole record and is closed to them.
 */
membersRouter.put('/:id/health-notes', requireFeatureWrite(HEALTH_NOTES_FEATURE, 'MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const parsed = parseHealthNotes(req.body?.health_notes);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const { rows: before } = await db.query(
      'SELECT id, gym_id, health_notes FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (before.length === 0) return res.status(404).json({ error: 'Member not found' });
    const audit = healthNotesAudit(readPerson('member', before[0]).health_notes, parsed.value);
    if (audit.previous) {
      const set = setProtectedSql(protectedColumns(
        { kind: 'member', gymId, id: Number(before[0].id) }, { health_notes: parsed.value }, { stored: before[0] }));
      await db.query(
        `UPDATE members SET modified_at = UTC_TIMESTAMP(), modified_by = ?${set.sql}
          WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
        [resolveRequestActor(tenantCtx), ...set.params, req.params.id, gymId],
      );
      recordAudit(req, { action: 'update', entityType: 'member', entityId: req.params.id, ...audit });
    }
    const member = await loadMemberDetail(gymId, String(req.params.id));
    if (!member) return res.status(404).json({ error: 'Member not found' });
    res.json(visibleMember(member, tenantCtx.roles));
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /members/:id/welcomed — #1367. The "Welcomed" checkbox on the Members page:
 * `{ welcomed: true }` stamps `welcomed_at` with now, `{ welcomed: false }` clears
 * it. A dedicated route (not `PUT /:id`, which overwrites every profile field
 * from the body) so ticking the box cannot blank anything else.
 */
membersRouter.put('/:id/welcomed', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const welcomed = req.body?.welcomed;
  if (typeof welcomed !== 'boolean') return res.status(400).json({ error: 'welcomed must be a boolean' });
  try {
    const { rows: before } = await db.query(
      'SELECT welcomed_at FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (before.length === 0) return res.status(404).json({ error: 'Member not found' });
    await db.query(
      `UPDATE members SET welcomed_at = ${welcomed ? 'UTC_TIMESTAMP()' : 'NULL'},
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [resolveRequestActor(tenantCtx), req.params.id, gymId],
    );
    const { rows } = await db.query(
      'SELECT welcomed_at FROM members WHERE id = ? AND gym_id = ?',
      [req.params.id, gymId],
    );
    recordAudit(req, {
      action: 'update',
      entityType: 'member',
      entityId: req.params.id,
      previous: { welcomed_at: before[0].welcomed_at },
      next: { welcomed_at: rows[0].welcomed_at },
    });
    res.json({ id: Number(req.params.id), welcomed_at: rows[0].welcomed_at });
  } catch (err) {
    next(err);
  }
});

/* ── Profile image (#1374) ──────────────────────────────────────────────────── */
//
// The storage half — the request judgement, upload-then-write, the clear and the
// sweep — is `member-image-storage.ts`, shared with
// the Member's own `POST`/`DELETE /me/profile/image` (#1375) so the two paths
// cannot disagree about what a valid photo is or where it goes. What stays here
// is the staff path's own: the `:id` looked up inside the tenant, the MEMBERS
// write guard, the row as `GET /:id` shapes it, and the audit row.
//
// A soft-deleted Member keeps both the column and the object: Members have a
// Recycle Bin restore, and every other media feature leaves objects alone on a
// soft delete.

/**
 * The gym-owned, live member this request is about, or the response that says
 * why there isn't one. Another gym's member is a 404, whatever the payload says.
 */
async function loadMemberForImage(
  req: any,
  res: any,
  options: { requireStoragePrefix: boolean },
): Promise<{ gymId: string; folderPrefix: string | null; member: MemberImageRow } | null> {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<MemberImageRow>(
    `SELECT ${MEMBER_IMAGE_COLUMNS} FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  const row = rows[0];
  if (!row) {
    res.status(404).json({ error: 'Member not found' });
    return null;
  }
  const folderPrefix = await gymStorageFolderPrefix(gymId);
  if (!folderPrefix && options.requireStoragePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return { gymId, folderPrefix, member: { id: row.id, image_url: row.image_url, image_thumbnail_url: row.image_thumbnail_url } };
}

membersRouter.post('/:id/image', requireModuleWrite('MEMBERS'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);

    const context = await loadMemberForImage(req, res, { requireStoragePrefix: true });
    if (!context) return;
    const { gymId, member } = context;
    const tenantCtx = getTenantContext(req);

    const stored = await storeMemberImage({
      gymId, folderPrefix: context.folderPrefix as string, member, images: parsed, modifiedBy: resolveRequestActor(tenantCtx),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);

    const updated = await loadMemberDetail(gymId, member.id);
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: member.id,
      previous: { image_url: member.image_url, image_thumbnail_url: member.image_thumbnail_url },
      next: { image_url: stored.image_url, image_thumbnail_url: stored.image_thumbnail_url },
    });
    res.json(updated && visibleMember(updated, tenantCtx.roles));
  } catch (err) { next(err); }
});

membersRouter.delete('/:id/image', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  try {
    const context = await loadMemberForImage(req, res, { requireStoragePrefix: false });
    if (!context) return;
    const { gymId, folderPrefix, member } = context;
    const tenantCtx = getTenantContext(req);

    await clearMemberImage({ gymId, folderPrefix, member, modifiedBy: resolveRequestActor(tenantCtx) });

    const updated = await loadMemberDetail(gymId, member.id);
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: member.id,
      previous: { image_url: member.image_url, image_thumbnail_url: member.image_thumbnail_url },
      next: { image_url: null, image_thumbnail_url: null },
    });
    res.json(updated && visibleMember(updated, tenantCtx.roles));
  } catch (err) { next(err); }
});

/**
 * #1390: send a communication to one Member. The same alert as #1391's
 * (`staff_message`, written awaited through `recordNotifications()`, so a 200
 * means the row exists), addressed to the Member of the row. Gated three times,
 * all server-side: the `membership.staff_communications` flag, that feature's own
 * write level (Admin, Trainers, Nutritionist and Front Desk) and the tenant
 * scope of the lookup. The Member is the URL's, never the body's.
 */
membersRouter.post(
  '/:id/communications',
  requireFeatureEnabled(MEMBER_COMMUNICATIONS_FEATURE),
  requireFeatureWrite(MEMBER_COMMUNICATIONS_FEATURE, 'MEMBERS'),
  async (req, res, next) => {
    try {
      const { gymId } = getTenantContext(req);
      const parsed = parseCommunicationInput(req.body);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });

      const { rows } = await db.query(
        'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
        [req.params.id, gymId],
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });

      const recipients = await recordNotifications(gymId, [{
        memberId: rows[0].id,
        type: 'staff_message',
        entityType: null,
        entityId: null,
        payload: {
          ...communicationPayloadFields(parsed),
          // #3803: who wrote it — first name and Staff id.
          ...(await loadCommunicationSender(getTenantContext(req))),
        },
      }]);

      recordAudit(req, {
        action: 'send_communication',
        entityType: 'member',
        entityId: req.params.id,
        next: { title: parsed.title, recipients },
      });
      res.json({ recipients });
    } catch (e) { next(e); }
  },
);

/** `null` when Clerk could not be asked (or there is no email to ask about). */
async function safeInvitationLookup(email: string | null): Promise<ClerkInvitationLookup | null> {
  if (!email) return null;
  try { return await lookupClerkInvitation(email); } catch { return null; }
}

/**
 * Writes the reconciled `invitation_id`, guarded on the value it was computed from so a
 * concurrent invite is never overwritten. Answers whether a row changed.
 */
async function applyInvitationReconciliation(
  gymId: string, memberId: string, storedInvitationId: string | null,
  reconciled: ReconciledInvitation, actor: string | null,
): Promise<boolean> {
  if (reconciled.storeInvitationId === undefined) return false;
  const next = reconciled.storeInvitationId;
  const { rowCount } = await db.query<any>(
    `UPDATE members SET invitation_id = ?,
            invited_at = IF(? IS NULL, invited_at, COALESCE(invited_at, UTC_TIMESTAMP())),
            modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL AND invitation_id <=> ?`,
    [next, next, actor, memberId, gymId, storedInvitationId],
  );
  return (rowCount ?? 0) > 0;
}

const CLERK_LOOKUP_FAILED = 'Could not check the Members App invitation in Clerk. Try again.';

membersRouter.post('/:id/invite', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberAppUrl = process.env.CORDEL_FITNESS_MEMBERS_URL ?? '';
  let memberEmail: string | null = null;
  try {
    const { rows } = await db.query(
      'SELECT email, clerk_user_id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
    memberEmail = rows[0].email;
    if (rows[0].clerk_user_id) return res.status(409).json({ error: 'This member already has portal access.' });

    const invitation = await clerkClient.invitations.createInvitation({
      emailAddress: rows[0].email,
      redirectUrl: `${memberAppUrl}/en/link?gym_id=${gymId}`,
      publicMetadata: memberInviteMetadata(gymId, String(req.params.id)),
    });
    await db.query(
      'UPDATE members SET invitation_id = ?, invited_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
      [invitation.id, resolveRequestActor(getTenantContext(req)), req.params.id],
    );
    recordAudit(req, { action: 'invite', entityType: 'member', entityId: req.params.id, next: { email: rows[0].email } });
    res.json({ ok: true });
  } catch (err: any) {
    // Clerk returns 422 when an invitation for this email already exists/user already exists
    if (err.status === 422) {
      const conflict = { error: 'An invitation or account already exists for this email.' };
      // #2183: reconcile the stored invitation with what Clerk actually holds. Read-only
      // towards Clerk (nothing is created), idempotent, and a lookup failure leaves the
      // plain 409 above. An existing account is reported, never auto-linked: linking is
      // /me/link's job, on the account holder's own sign-in.
      try {
        const [invRes, userRes] = await Promise.all([
          listPendingInvitations(memberEmail!),
          clerkClient.users.getUserList({ emailAddress: [memberEmail!] }),
        ]);
        const found = resolveInviteConflict(memberEmail!, invRes, listItems(userRes));
        if (found.kind === 'pending_invitation') {
          await db.query(
            `UPDATE members SET invitation_id = ?, invited_at = COALESCE(invited_at, UTC_TIMESTAMP()),
                    modified_at = UTC_TIMESTAMP(), modified_by = ?
              WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL AND (invitation_id IS NULL OR invitation_id <> ?)`,
            [found.invitationId, resolveRequestActor(getTenantContext(req)), req.params.id, gymId, found.invitationId],
          );
          return res.status(409).json({ ...conflict, reconciled: 'pending_invitation', has_pending_invitation: true });
        }
        if (found.kind === 'account_exists') {
          // The refusal is the evidence the member was invited outside Gymdesk: keep it as history.
          await db.query(
            `UPDATE members SET invited_at = COALESCE(invited_at, UTC_TIMESTAMP()), modified_at = UTC_TIMESTAMP(), modified_by = ?
              WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL AND invited_at IS NULL`,
            [resolveRequestActor(getTenantContext(req)), req.params.id, gymId],
          );
          return res.status(409).json({ ...conflict, reconciled: 'account_exists' });
        }
      } catch {
        // fall through to the plain conflict
      }
      return res.status(409).json(conflict);
    }
    next(err);
  }
});

// POST /:id/reinvite — "Resend Members App Invitation" (#2680, #3964). The lifecycle is
// the shared `resendClerkInvitation()` (Clerk is asked first, every pending invitation
// for the email is revoked, then the replacement is created), the one Staff's resend
// runs too. This route supplies the Member's invitation data and persists the result.
membersRouter.post('/:id/reinvite', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberAppUrl = process.env.CORDEL_FITNESS_MEMBERS_URL ?? '';
  const actor = resolveRequestActor(getTenantContext(req));
  try {
    const { rows } = await db.query(
      'SELECT email, clerk_user_id, invitation_id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
    if (rows[0].clerk_user_id) return res.status(400).json({ error: 'This member has already linked their account.' });

    const result = await resendClerkInvitation({
      email: rows[0].email,
      redirectUrl: `${memberAppUrl}/en/link?gym_id=${gymId}`,
      publicMetadata: memberInviteMetadata(gymId, String(req.params.id)),
      // A Member with no pending invitation is sent to Invite (or, with an account, to the
      // account link): the stored reference is reconciled below instead of resending.
      requirePending: true,
    });

    switch (result.outcome) {
      case 'lookup_failed':
        return res.status(502).json({ error: CLERK_LOOKUP_FAILED });
      case 'account_exists': {
        // An existing account is linked through the account link (#3859), never invited.
        // A stored invitation Clerk no longer holds is cleared; one still pending is kept
        // for Cancel Invitation.
        const reconciled = reconcileMemberInvitation({ linked: false, storedInvitationId: rows[0].invitation_id, lookup: result.lookup });
        await applyInvitationReconciliation(gymId, String(req.params.id), rows[0].invitation_id, reconciled, actor);
        return res.status(409).json({
          error: 'A Clerk account already exists for this email. Send an account link instead.',
          invitation_state: 'account_exists',
        });
      }
      case 'not_pending': {
        const reconciled = reconcileMemberInvitation({ linked: false, storedInvitationId: rows[0].invitation_id, lookup: result.lookup });
        await applyInvitationReconciliation(gymId, String(req.params.id), rows[0].invitation_id, reconciled, actor);
        return res.status(409).json({
          error: 'No pending invitation for this member. Use Invite to Members App instead.',
          invitation_state: reconciled.state,
        });
      }
      case 'create_failed':
        // The previous invitation is already revoked: the row must not keep pointing at it.
        await db.query(
          'UPDATE members SET invitation_id = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
          [actor, req.params.id, gymId],
        );
        if (result.conflict) return res.status(409).json({ error: 'An invitation or account already exists for this email.' });
        throw result.error;
      case 'sent':
        await db.query(
          'UPDATE members SET invitation_id = ?, invited_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
          [result.invitationId, actor, req.params.id],
        );
        recordAudit(req, { action: 'reinvite', entityType: 'member', entityId: req.params.id, next: { email: rows[0].email } });
        {
          // A previous invitation Clerk would not revoke does not stop the resend: the
          // replacement is sent and the Admin warns (#3964 follow-up).
          const warning = resendWarning(result);
          return res.json(warning ? { ok: true, warning } : { ok: true });
        }
    }
  } catch (err: any) {
    next(err);
  }
});

// POST /:id/revoke-invite — "Cancel Members App Invitation" (#2680): revokes the pending
// invitation(s) Clerk actually holds for the member and clears the stored reference. The
// member row and everything attached to it are untouched.
membersRouter.post('/:id/revoke-invite', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const actor = resolveRequestActor(getTenantContext(req));
  try {
    const { rows } = await db.query(
      'SELECT email, clerk_user_id, invitation_id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
    if (rows[0].clerk_user_id) return res.status(400).json({ error: 'This member has already linked their account; nothing to revoke.' });

    const lookup = await safeInvitationLookup(rows[0].email);
    const reconciled = reconcileMemberInvitation({ linked: false, storedInvitationId: rows[0].invitation_id, lookup });
    if (reconciled.state !== 'invitation_pending') {
      await applyInvitationReconciliation(gymId, String(req.params.id), rows[0].invitation_id, reconciled, actor);
      if (!lookup) return res.status(502).json({ error: CLERK_LOOKUP_FAILED });
      return res.status(400).json({ error: 'No pending invitation for this member.', invitation_state: reconciled.state });
    }
    // With no lookup, the stored invitation is the one known to Clerk.
    const ids = lookup ? lookup.pendingInvitationIds : [reconciled.invitationId!];

    try {
      await revokeInvitations(ids);
    } catch (err: any) {
      console.error('Failed to revoke member invitation:', { memberId: req.params.id, error: err.message });
      return res.status(502).json({ error: 'Failed to revoke invitation in Clerk.' });
    }

    await db.query(
      'UPDATE members SET invitation_id = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
      [actor, req.params.id],
    );
    recordAudit(req, { action: 'revoke_invite', entityType: 'member', entityId: req.params.id });
    res.status(204).send();
  } catch (err) { next(err); }
});

/**
 * #3859: a Clerk account link for a Member whose email already has a Clerk account
 * (`invitation_state` `account_exists`), where an invitation cannot be created.
 * Gymdesk sends no email: the response carries the URL, once, for staff to copy and
 * send. Creating one supersedes the Member's earlier links. Linking happens only when
 * the account holder opens it, signs in and `POST /me/link/account-link` verifies the account.
 */
membersRouter.post('/:id/account-link', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const { rows } = await db.query<any>(
      'SELECT id, email, clerk_user_id, preferred_locale FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    const member = rows[0];
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (member.clerk_user_id) {
      return res.status(409).json({ code: 'already_linked', error: 'This member has already linked their account.' });
    }
    if (!member.email) return res.status(400).json({ code: 'no_email', error: 'This member has no email address.' });

    const lookup = await safeInvitationLookup(member.email);
    if (!lookup) return res.status(502).json({ code: 'clerk_unavailable', error: CLERK_LOOKUP_FAILED });
    if (!lookup.accountExists) {
      return res.status(409).json({
        code: 'no_clerk_account',
        error: 'No Clerk account exists for this email. Invite the member instead.',
      });
    }

    const link = await createAccountLink(gymId, member, resolveRequestActor(ctx));
    // The URL carries the secret, so it is never audited; the email and expiry are.
    recordAudit(req, {
      action: 'create_account_link', entityType: 'member', entityId: String(member.id),
      next: { email: link.email, expires_at: link.expires_at },
    });
    res.status(201).json(link);
  } catch (err) { next(err); }
});

membersRouter.delete('/:id', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  try {
    const { rows } = await db.query(
      'SELECT id, clerk_user_id, invitation_id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found' });
    const clerkUserId: string | null = rows[0].clerk_user_id;

    // If a portal invitation is still pending (never accepted), revoke it so the
    // invite link can't be used to resurrect access after the member is removed.
    if (!clerkUserId && rows[0].invitation_id) {
      try {
        await clerkClient.invitations.revokeInvitation(rows[0].invitation_id);
      } catch (err: any) {
        console.error('Failed to revoke member invitation on delete:', { memberId: req.params.id, error: err.message });
        // Continue with the soft-delete even if revoke fails.
      }
    }

    // #709: a login whose last link was this member would be left orphaned in
    // Clerk. Delete it FIRST, as staff revokeAccess() does: if Clerk fails,
    // nothing changes here. Only then (or when Clerk no longer has the account)
    // is the member unlinked. A login still linked elsewhere (another gym,
    // staff, superadmin) is kept and the member stays linked to it, so a
    // Recycle Bin restore reconnects them exactly as before.
    let unlinkLogin = false;
    let clerkAccountDeleted = false;
    if (clerkUserId) {
      try {
        ({ unlinkLogin, clerkAccountDeleted } = await removeLoginIfUnlinked(clerkUserId, [gymId]));
      } catch (err: any) {
        if (!(err instanceof ClerkLoginRemovalError)) throw err;
        console.error('Failed to delete Clerk user on member delete:', { memberId: req.params.id, error: err.message });
        return res.status(502).json({ error: 'Failed to delete the member\'s login in Clerk. The member was not deleted.' });
      }
      if (unlinkLogin) {
        await db.query(
          "DELETE FROM gym_memberships WHERE user_id = ? AND gym_id = ? AND role = 'member'",
          [clerkUserId, gymId],
        );
      }
    }

    const { rowCount } = await db.query(
      `UPDATE members SET deleted_at = UTC_TIMESTAMP(), invitation_id = NULL, deleted_by = ?${unlinkLogin ? ', clerk_user_id = NULL' : ''}
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [resolveRequestActor(tenantCtx), req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Member not found' });
    recordAudit(req, {
      action: 'soft_delete',
      entityType: 'member',
      entityId: req.params.id,
      ...(clerkUserId ? { next: { login_unlinked: unlinkLogin, clerk_account_deleted: clerkAccountDeleted } } : {}),
    });
    res.status(204).send();
  } catch (err) { next(err); }
});
