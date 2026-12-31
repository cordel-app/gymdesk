import { resolveRequestActor } from '../domain/auditActor';
import { staffSearchParams, staffSearchSql } from '../domain/staffSearch';
import { Router, Request, Response, NextFunction } from 'express';
import {
  gymStorageFolderPrefix, isMemberImageRefusal, memberImageBodyParser, memberImageUploadRateLimit,
  parseMemberImageRequest, STORAGE_NOT_INITIALIZED,
} from './member-image-storage';
import {
  STAFF_IMAGE_COLUMNS, clearStaffImage, storeStaffImage,
} from './staff-image-storage';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { protectedColumns, readPeople, readPerson, setProtectedSql, storeNewPersonFields } from '../infra/personal-data';
import { soleActiveCenterId } from '../infra/centerContext';
import { getTenantContext, requireModuleAccess, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { staffWithMembers } from './member-assigned-staff';
import { recordAudit } from '../infra/audit';
import { parseStaffLocationFlags, staffLocationConflict, STAFF_AT_CENTER_SQL } from '../domain/staffLocations';
import { AppRole, STAFF_PROFILES, roleForProfile } from '../infra/permissions';
import { canSeeStaffPersonalData, visibleStaff } from '../domain/personalDataFields';
import { maskDocumentId } from '../domain/documentId';
import { parseStaffProfilesInput, primaryProfile } from '../domain/staffProfiles';
import { STAFF_PROFILES_SQL, writeStaffProfiles } from './staff-profiles';
import {
  AccessError, MembershipRow, GrantStatus,
  getMembership, grantAccess, resendInvitation, revokeAccess, linkGymInvite, isPendingInvite,
} from '../infra/staff-access';

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

export const staffRouter = Router();
export const staffLinkRouter = Router();

/**
 * #592: every Staff record owns (at most) one gym_memberships row — the login
 * behind it — via `staff.gym_membership_id`. Access is granted on creation
 * with the role derived from the HR `profile` (see PROFILE_ROLE_MAP), kept in
 * sync on update, and revoked on deactivate/delete. The old Team page
 * (`gym-users.ts`) that used to manage gym_memberships directly is gone.
 */

function accessErrorToResponse(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof AccessError) return res.status(err.status).json({ error: err.message });
  return next(err);
}

/** #4781: the national id never reaches audit_logs whole, as the Member's never does (#513). */
function forAudit<T extends { national_id?: string | null }>(row: T): T {
  return row?.national_id == null ? row : { ...row, national_id: maskDocumentId(row.national_id) };
}

/** The record as it is stored, its protected fields maybe encrypted (#4784); `loadStaff()` reads it. */
async function loadStoredStaff(id: unknown, gymId: string): Promise<any | null> {
  const { rows } = await db.query<any>(
    'SELECT * FROM staff WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [id, gymId],
  );
  return rows[0] ?? null;
}

async function loadStaff(id: unknown, gymId: string): Promise<any | null> {
  const stored = await loadStoredStaff(id, gymId);
  return stored && readPerson('staff', stored);
}

async function linkedMembership(staffRow: any): Promise<MembershipRow | null> {
  return staffRow.gym_membership_id ? getMembership(staffRow.gym_membership_id) : null;
}

/** Self-edit + last-admin guards, carried over from the Team router. */
async function assertMembershipChange(
  req: Request,
  membership: MembershipRow,
  next: { role?: AppRole; remove?: boolean },
): Promise<string | null> {
  const { userId, gymId } = getTenantContext(req);
  if (membership.user_id === userId) {
    return next.remove
      ? 'Cannot revoke your own access — ask a peer admin.'
      : 'Cannot change your own role — ask a peer admin.';
  }
  const losesAdmin = membership.role === 'admin' && (next.remove || (next.role && next.role !== 'admin'));
  if (losesAdmin && !isPendingInvite(membership)) {
    const { rows } = await db.query<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM gym_memberships WHERE gym_id = ? AND role = 'admin' AND status = 'active'",
      [gymId],
    );
    if (Number(rows[0].cnt) <= 1) {
      return next.remove ? 'Cannot revoke the last admin in this gym.' : 'Cannot demote the last admin in this gym.';
    }
  }
  return null;
}

/** Grant access for a staff row and store the link. Returns what the API reports as `access`. */
async function grantForStaff(
  req: Request,
  staffRow: { id: number; gym_id: string; email: string; first_name: string; last_name: string; profile: string },
  clerkUser?: any,
): Promise<{ status: GrantStatus | 'error'; error?: string }> {
  const role = roleForProfile(staffRow.profile)!;
  try {
    const result = await grantAccess(req, {
      gymId: staffRow.gym_id,
      email: staffRow.email,
      role,
      name: `${staffRow.first_name} ${staffRow.last_name}`,
      ...(clerkUser !== undefined ? { clerkUser } : {}),
    });
    await db.query('UPDATE staff SET gym_membership_id = ? WHERE id = ?', [result.membershipId, staffRow.id]);
    return { status: result.status };
  } catch (err: any) {
    // A member/staff email collision (#594) is the caller's to report as 409 —
    // callers check it before saving anything, so this only fires on a race.
    if (err instanceof AccessError && err.status === 409) throw err;
    // Any other failure: the staff row is already saved — surface it so the admin
    // can retry from the App access section instead of losing the HR record.
    return { status: 'error', error: err instanceof AccessError ? err.message : (err?.message ?? 'Unknown error') };
  }
}

/**
 * #440: resolve a staff member's center assignment for creation. Mirrors
 * members.ts's resolveMemberCenters, except a staff member is allowed zero
 * centers (an empty `center_ids` array, or none supplied for a multi-center
 * gym, leaves them unassigned rather than erroring) — unlike members, no
 * access-control path depends on a staff member having a center.
 */
async function resolveStaffCenters(
  gymId: string,
  centerIds: unknown,
  defaultCenterId: unknown,
): Promise<{ ids: number[]; defaultId: number | null } | { error: string }> {
  if (Array.isArray(centerIds)) {
    if (centerIds.length === 0) return { ids: [], defaultId: null };
    const ids = centerIds.map((id) => Number(id));
    const defaultId = ids.length === 1 ? ids[0] : Number(defaultCenterId);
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
  const soleId = await soleActiveCenterId(gymId);
  if (soleId != null) return { ids: [soleId], defaultId: soleId };
  return { ids: [], defaultId: null };
}

const STAFF_SELECT = `
  s.id,
  s.gym_id,
  s.gym_membership_id,
  s.first_name,
  s.last_name,
  s.email,
  s.mobile_phone,
  s.profile_photo_url,
  s.image_url,
  s.image_thumbnail_url,
  s.date_of_birth,
  s.national_id,
  s.profile,
  ${STAFF_PROFILES_SQL('s')} AS profiles,
  s.employment_status,
  s.current_status,
  s.hire_date,
  s.contract_end_date,
  s.termination_date,
  s.direct_manager_id,
  CONCAT(m.first_name, ' ', m.last_name) AS direct_manager_name,
  s.employee_number,
  s.company_email,
  s.company_phone,
  s.personal_phone,
  s.emergency_contact,
  s.emergency_phone,
  s.working_days,
  s.work_start_time,
  s.work_end_time,
  s.break_duration_minutes,
  s.notes,
  s.all_centers,
  s.online_access,
  s.deleted_at,
  s.created_at,
  s.modified_at,
  s.created_by,
  s.modified_by,
  s.deleted_by,
  CASE
    WHEN s.contract_end_date IS NULL THEN NULL
    ELSE DATEDIFF(s.contract_end_date, UTC_DATE())
  END AS contract_days_remaining
`;

const STAFF_FROM = `
  FROM staff s
  LEFT JOIN staff m ON m.id = s.direct_manager_id AND m.gym_id = s.gym_id AND m.deleted_at IS NULL
`;

const VALID_SORT: Record<string, string> = {
  name: 's.last_name, s.first_name',
  hire_date: 's.hire_date',
  contract_end_date: 's.contract_end_date',
  profile: 's.profile',
  employment_status: 's.employment_status',
  current_status: 's.current_status',
  created_at: 's.created_at',
};

/** #4781: what these order by is personal data; for a reader who does not receive it they are no sort at all. */
const PERSONAL_SORTS = ['hire_date', 'contract_end_date', 'employment_status'];

staffRouter.get('/', async (req, res) => {
  const { gymId, roles } = getTenantContext(req);
  const seesPersonal = canSeeStaffPersonalData(roles);
  if (req.query.employment_status && !seesPersonal) {
    return res.status(403).json({ error: 'You cannot filter by employment status', code: 'field_not_available' });
  }

  const joins: string[] = [];
  const where: string[] = ['s.deleted_at IS NULL', 's.gym_id = ?'];
  const params: any[] = [gymId];

  if (req.query.center_id) {
    // #3739: a staff member assigned to all centers is at every one of them.
    where.push(STAFF_AT_CENTER_SQL);
    params.push(Number(req.query.center_id));
  }
  if (req.query.q) {
    const searched = { employeeNumber: seesPersonal };
    where.push(staffSearchSql('s', searched));
    params.push(...staffSearchParams(String(req.query.q), searched));
  }
  // #4060: a profile filter matches any profile the record holds, not only its primary one.
  if (req.query.profile) {
    where.push('(s.profile = ? OR EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.staff_id = s.id AND sp.profile = ?))');
    params.push(req.query.profile, req.query.profile);
  }
  if (req.query.employment_status) { where.push('s.employment_status = ?'); params.push(req.query.employment_status); }
  if (req.query.current_status) { where.push('s.current_status = ?'); params.push(req.query.current_status); }

  const sort = String(req.query.sort ?? '');
  const sortCol = (seesPersonal || !PERSONAL_SORTS.includes(sort) ? VALID_SORT[sort] : undefined) ?? 's.last_name, s.first_name';
  const sortDir = req.query.dir === 'desc' ? 'DESC' : 'ASC';

  const { rows } = await db.query(
    `SELECT ${STAFF_SELECT} ${STAFF_FROM} ${joins.join(' ')} WHERE ${where.join(' AND ')} ORDER BY ${sortCol} ${sortDir}`,
    params,
  );
  res.json(readPeople('staff', rows).map((row) => visibleStaff(row, roles)));
});

/** #4840: Staff → Assigned Members. It names Members, so it also needs their module; the caller's own limit applies.
 * `?staff_id=` answers one staff member, for their card. */
staffRouter.get('/assigned-members', requireModuleAccess('MEMBERS'), requireFeatureEnabled('organization.staff.assigned_members'),
  async (req, res, next) => {
    const { staff_id } = req.query;
    const staffId = staff_id === undefined ? undefined : Number(staff_id);
    if (staffId !== undefined && (!Number.isInteger(staffId) || staffId <= 0)) {
      return res.status(400).json({ error: 'staff_id must be a staff id' });
    }
    try { res.json({ items: await staffWithMembers(req, staffId) }); } catch (err) { next(err); }
  });

staffRouter.get('/:id', async (req, res) => {
  const { gymId, roles } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ? AND s.gym_id = ? AND s.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json(visibleStaff(readPerson('staff', rows[0]), roles));
});

staffRouter.get('/:id/clerk-status', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<any>(
    'SELECT gym_membership_id FROM staff WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });

  const { gym_membership_id } = rows[0];
  if (!gym_membership_id) return res.json({ status: 'not_enrolled', userId: null });

  const { rows: memberships } = await db.query<any>(
    'SELECT user_id, status, email FROM gym_memberships WHERE id = ?',
    [gym_membership_id],
  );
  if (!memberships[0]) return res.json({ status: 'not_enrolled', userId: null });

  const { user_id, status, email: invitedEmail } = memberships[0];
  if (status === 'invited' || String(user_id).startsWith('invited_')) {
    // #3858: the address the pending invitation went to, so Resend Invite can say
    // when it differs from the record's current email.
    return res.json({ status: 'invited', userId: null, invited_email: invitedEmail ?? null });
  }

  try {
    const user = await clerkClient.users.getUser(user_id);
    const clerkStatus = user.banned || user.locked ? 'suspended' : 'active';
    return res.json({ status: clerkStatus, userId: user_id });
  } catch (err: any) {
    if (err.status === 404) return res.json({ status: 'error', userId: user_id });
    next(err);
  }
});

/** Whether a record may name this staff member as its direct manager: none, or one of the same gym. */
async function isManagerOfGym(gymId: string, managerId: unknown): Promise<boolean> {
  if (managerId == null) return true;
  const { rows } = await db.query('SELECT 1 FROM staff WHERE id = ? AND gym_id = ?', [managerId, gymId]);
  return rows.length > 0;
}
const MANAGER_NOT_FOUND = 'direct_manager_id not found for this gym';

staffRouter.post('/', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const actor = resolveRequestActor(tenantCtx);
  const {
    first_name, last_name, email, mobile_phone, profile_photo_url,
    date_of_birth, national_id, profile, employment_status, current_status,
    hire_date, contract_end_date, termination_date,
    center_ids, default_center_id, direct_manager_id, employee_number,
    company_email, company_phone, personal_phone, emergency_contact, emergency_phone,
    working_days, work_start_time, work_end_time, break_duration_minutes, notes,
  } = req.body;

  if (!first_name || !last_name || !email || (!profile && !req.body.profiles) || !hire_date) {
    return res.status(400).json({ error: 'first_name, last_name, email, profiles, and hire_date are required' });
  }
  const parsedProfiles = parseStaffProfilesInput(req.body);
  if ('error' in parsedProfiles) return res.status(400).json({ error: parsedProfiles.error });
  const profiles = parsedProfiles.profiles!;

  // #3739: All centers and Online beside the specific centers.
  const locationFlags = parseStaffLocationFlags(req.body);
  if ('error' in locationFlags) return res.status(400).json({ error: locationFlags.error });
  const allCenters = locationFlags.allCenters ?? false;
  const onlineAccess = locationFlags.online ?? false;
  const conflict = staffLocationConflict(allCenters, center_ids);
  if (conflict) return res.status(400).json({ error: conflict });

  const centers = allCenters
    ? { ids: [] as number[], defaultId: null }
    : await resolveStaffCenters(gymId, center_ids, default_center_id);
  if ('error' in centers) return res.status(400).json({ error: centers.error });

  try {
    if (!(await isManagerOfGym(gymId, direct_manager_id))) return res.status(400).json({ error: MANAGER_NOT_FOUND });
    const insertId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO staff (
          gym_id, first_name, last_name, email, mobile_phone, profile_photo_url,
          date_of_birth, profile, employment_status, current_status,
          hire_date, contract_end_date, termination_date,
          direct_manager_id, employee_number,
          company_email, company_phone, personal_phone, emergency_contact, emergency_phone,
          working_days, work_start_time, work_end_time, break_duration_minutes,
          all_centers, online_access,
          created_by, modified_by, created_at, modified_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP()
        )`,
        [
          gymId, first_name, last_name, email, mobile_phone ?? null, profile_photo_url ?? null,
          date_of_birth ?? null, primaryProfile(profiles),
          employment_status ?? 'active', current_status ?? 'available',
          hire_date, contract_end_date ?? null, termination_date ?? null,
          direct_manager_id ?? null, employee_number ?? null,
          company_email ?? null, company_phone ?? null, personal_phone ?? null,
          emergency_contact ?? null, emergency_phone ?? null,
          working_days ?? null, work_start_time ?? null, work_end_time ?? null,
          break_duration_minutes ?? null,
          allCenters ? 1 : 0, onlineAccess ? 1 : 0,
          actor, actor,
        ],
      );
      await storeNewPersonFields(tx, { kind: 'staff', gymId, id: Number(insertId) }, { document: national_id, notes });
      await writeStaffProfiles(tx, gymId, insertId, profiles);
      for (const centerId of centers.ids) {
        await tx.query(
          `INSERT INTO staff_centers (gym_id, staff_id, center_id, is_default, assigned_at, created_by)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
          [gymId, insertId, centerId, centerId === centers.defaultId, actor],
        );
      }
      return insertId;
    });

    // #3858: creating the HR record sends nothing. App access is granted only
    // through the explicit, confirmed Invite of the App Access section
    // (POST /staff/:id/access). The #594 email check above still ran.
    const access = { status: 'not_enrolled' as const };

    const { rows } = await db.query(
      `SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ?`,
      [insertId],
    );
    const created = readPerson('staff', rows[0]);

    recordAudit(req, {
      action: 'create',
      entityType: 'staff',
      entityId: insertId,
      entityName: `${first_name} ${last_name}`,
      next: forAudit(created),
    });

    res.status(201).json({ ...created, access });
  } catch (err: any) {
    accessErrorToResponse(err, res, next);
  }
});

staffRouter.put('/:id', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;

  const stored = await loadStoredStaff(req.params.id, gymId);
  if (!stored) return res.status(404).json({ error: 'Staff member not found' });
  const prev = readPerson('staff', stored);

  const {
    first_name, last_name, email, mobile_phone, profile_photo_url,
    date_of_birth, national_id, employment_status, current_status,
    hire_date, contract_end_date, termination_date,
    direct_manager_id, employee_number,
    company_email, company_phone, personal_phone, emergency_contact, emergency_phone,
    working_days, work_start_time, work_end_time, break_duration_minutes, notes,
  } = req.body;
  // Before anything else is written: it may refuse the save (#4784).
  const protectedSet = setProtectedSql(protectedColumns(
    { kind: 'staff', gymId, id: Number(prev.id) }, { document: national_id, notes }, { stored }));

  const parsedProfiles = parseStaffProfilesInput(req.body);
  if ('error' in parsedProfiles) return res.status(400).json({ error: parsedProfiles.error });
  const nextProfiles = parsedProfiles.profiles;
  if (!(await isManagerOfGym(gymId, direct_manager_id))) return res.status(400).json({ error: MANAGER_NOT_FOUND });

  const nextProfile = nextProfiles ? primaryProfile(nextProfiles) : prev.profile;
  const nextRole = roleForProfile(nextProfile);
  const nextName = `${first_name ?? prev.first_name} ${last_name ?? prev.last_name}`;
  const nextEmail = String(email ?? prev.email).trim().toLowerCase();

  // A linked login follows the HR record: profile change → role change (guarded
  // like the old Team role edit), name change → gm.name, and a changed email on
  // a still-pending invite cancels that invitation (#3858: nothing is re-sent on
  // save; the admin invites the new address from App Access).
  const membership = await linkedMembership(prev);
  if (membership && nextRole && nextRole !== membership.role) {
    const blocked = await assertMembershipChange(req, membership, { role: nextRole });
    if (blocked) return res.status(400).json({ error: blocked });
  }

  // A record saved as inactive loses its login, same as PATCH /deactivate. Since
  // #3858 a save never grants one: an active record with no login is invited
  // explicitly from App Access (POST /staff/:id/access), after a confirmation.
  const nextStatus = employment_status ?? prev.employment_status;
  const willRevoke = !!membership && nextStatus === 'inactive';
  if (membership && willRevoke) {
    const blocked = await assertMembershipChange(req, membership, { remove: true });
    if (blocked) return res.status(400).json({ error: blocked });
  }

  try {
    const emailWasChanged = nextEmail !== String(prev.email).trim().toLowerCase();

    await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE staff SET
        first_name = ?, last_name = ?, email = ?, mobile_phone = ?, profile_photo_url = ?,
        date_of_birth = ?, profile = ?, employment_status = ?, current_status = ?,
        hire_date = ?, contract_end_date = ?, termination_date = ?,
        direct_manager_id = ?, employee_number = ?,
        company_email = ?, company_phone = ?, personal_phone = ?, emergency_contact = ?, emergency_phone = ?,
        working_days = ?, work_start_time = ?, work_end_time = ?, break_duration_minutes = ?,
        modified_by = ?, modified_at = UTC_TIMESTAMP()${protectedSet.sql}
      WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        first_name ?? prev.first_name, last_name ?? prev.last_name,
        email ?? prev.email, mobile_phone ?? null, profile_photo_url ?? null,
        date_of_birth ?? null,
        nextProfile, employment_status ?? prev.employment_status,
        current_status ?? prev.current_status,
        hire_date ?? prev.hire_date, contract_end_date ?? null, termination_date ?? null,
        direct_manager_id ?? null, employee_number ?? null,
        company_email ?? null, company_phone ?? null, personal_phone ?? null,
        emergency_contact ?? null, emergency_phone ?? null,
        working_days ?? null, work_start_time ?? null, work_end_time ?? null,
        break_duration_minutes ?? null,
        resolveRequestActor(tenantCtx),
        ...protectedSet.params,
        req.params.id, gymId,
      ],
    );
    if (nextProfiles) await writeStaffProfiles(tx, gymId, Number(req.params.id), nextProfiles);
    });

    let access: { status: string; error?: string } | undefined;
    if (membership && willRevoke) {
      await revokeAccess(req, membership, { deleteClerkUser: false });
      await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [prev.id]);
      access = { status: 'not_enrolled' };
    } else if (membership) {
      if (isPendingInvite(membership) && emailWasChanged) {
        // #3858: the invitation went to an address the record no longer holds.
        // Cancel it and send nothing; App Access offers Invite to the new one.
        await revokeAccess(req, membership, { deleteClerkUser: false });
        await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [prev.id]);
        access = { status: 'not_enrolled' };
      } else if (nextRole !== membership.role || nextName !== membership.name) {
        await db.query('UPDATE gym_memberships SET role = ?, name = ? WHERE id = ?', [nextRole, nextName, membership.id]);
        if (nextRole !== membership.role) {
          recordAudit(req, { action: 'change_role', entityType: 'gym_user', entityId: String(membership.id), previous: { role: membership.role }, next: { role: nextRole } });
        }
      }
    }

    const { rows } = await db.query(
      `SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ?`,
      [req.params.id],
    );
    const updated = readPerson('staff', rows[0]);

    recordAudit(req, {
      action: 'update',
      entityType: 'staff',
      entityId: Number(req.params.id),
      entityName: `${updated.first_name} ${updated.last_name}`,
      previous: forAudit(prev),
      next: forAudit(updated),
    });

    res.json(access ? { ...updated, access } : updated);
  } catch (err: any) {
    accessErrorToResponse(err, res, next);
  }
});

staffRouter.patch('/:id/deactivate', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const staffRow = await loadStaff(req.params.id, gymId);
  if (!staffRow) return res.status(404).json({ error: 'Staff member not found' });

  try {
    // Deactivating an employee removes their login (a pending invite is revoked)
    // but keeps the Clerk account — re-activation just needs a fresh invitation.
    const membership = await linkedMembership(staffRow);
    if (membership) {
      const blocked = await assertMembershipChange(req, membership, { remove: true });
      if (blocked) return res.status(400).json({ error: blocked });
      await revokeAccess(req, membership, { deleteClerkUser: false });
    }

    await db.query(
      `UPDATE staff SET employment_status = 'inactive', gym_membership_id = NULL, modified_by = ?, modified_at = UTC_TIMESTAMP()
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [resolveRequestActor(tenantCtx), req.params.id, gymId],
    );

    const { rows } = await db.query(
      `SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ?`,
      [req.params.id],
    );
    recordAudit(req, {
      action: 'deactivate',
      entityType: 'staff',
      entityId: Number(req.params.id),
      entityName: `${rows[0].first_name} ${rows[0].last_name}`,
    });
    res.json(readPerson('staff', rows[0]));
  } catch (err) {
    accessErrorToResponse(err, res, next);
  }
});

staffRouter.post('/:id/duplicate', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const actor = resolveRequestActor(tenantCtx);

  const { rows } = await db.query(
    'SELECT * FROM staff WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  // A field that cannot be read is empty in the copy and stays as it is in the original.
  const src = readPerson('staff', rows[0]);

  try {
    const insertId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO staff (
          gym_id, first_name, last_name, email, mobile_phone,
          date_of_birth, profile, employment_status, current_status,
          hire_date, contract_end_date, termination_date,
          direct_manager_id,
          company_email, company_phone, personal_phone, emergency_contact, emergency_phone,
          working_days, work_start_time, work_end_time, break_duration_minutes,
          all_centers, online_access,
          created_by, modified_by, created_at, modified_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP()
        )`,
        [
          gymId,
          `${src.first_name} (copy)`, src.last_name, src.email, src.mobile_phone,
          src.date_of_birth, src.profile, 'active', 'available',
          src.hire_date, src.contract_end_date, null,
          src.direct_manager_id,
          src.company_email, src.company_phone, src.personal_phone,
          src.emergency_contact, src.emergency_phone,
          src.working_days, src.work_start_time, src.work_end_time,
          src.break_duration_minutes,
          src.all_centers ? 1 : 0, src.online_access ? 1 : 0,
          actor, actor,
        ],
      );

      await storeNewPersonFields(tx, { kind: 'staff', gymId, id: Number(insertId) }, { document: src.national_id, notes: src.notes });

      // #4060: the copy holds the same profiles.
      await tx.query(
        `INSERT INTO staff_profiles (gym_id, staff_id, profile)
         SELECT gym_id, ?, profile FROM staff_profiles WHERE staff_id = ? AND gym_id = ? ORDER BY id`,
        [insertId, req.params.id, gymId],
      );

      const { rows: srcCenters } = await tx.query<{ center_id: number; is_default: boolean }>(
        'SELECT center_id, is_default FROM staff_centers WHERE staff_id = ? AND gym_id = ? AND deleted_at IS NULL',
        [req.params.id, gymId],
      );
      for (const sc of srcCenters) {
        await tx.query(
          `INSERT INTO staff_centers (gym_id, staff_id, center_id, is_default, assigned_at, created_by)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
          [gymId, insertId, sc.center_id, sc.is_default, actor],
        );
      }
      return insertId;
    });

    const { rows: duped } = await db.query(
      `SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ?`,
      [insertId],
    );
    res.status(201).json(readPerson('staff', duped[0]));
  } catch (err: any) {
    next(err);
  }
});

// ─── Image (#2262) ────────────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `staff.image_url` /
// `image_thumbnail_url`. Processing and limits are the Member photo's.

async function loadStaffForImage(req: Request, res: Response, requirePrefix: boolean) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${STAFF_IMAGE_COLUMNS} FROM staff WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) { res.status(404).json({ error: 'Staff member not found' }); return null; }
  const prefix = await gymStorageFolderPrefix(gymId);
  if (!prefix && requirePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return { gymId, prefix, staff: rows[0] };
}

async function readStaffForImageAnswer(gymId: string, id: number | string) {
  const { rows } = await db.query(`SELECT ${STAFF_SELECT} ${STAFF_FROM} WHERE s.id = ? AND s.gym_id = ?`, [id, gymId]);
  return rows[0] && readPerson('staff', rows[0]);
}

staffRouter.post('/:id/image', requireRole('admin'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadStaffForImage(req, res, true);
    if (!context) return;
    const { gymId, staff } = context;
    const stored = await storeStaffImage({
      gymId, prefix: context.prefix as string, staff, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'staff', entityId: Number(staff.id),
      entityName: `${staff.first_name} ${staff.last_name}`,
      previous: { image_url: staff.image_url }, next: { image_url: stored.image_url },
    });
    res.json(await readStaffForImageAnswer(gymId, staff.id));
  } catch (err) { next(err); }
});

staffRouter.delete('/:id/image', requireRole('admin'), async (req, res, next) => {
  try {
    const context = await loadStaffForImage(req, res, false);
    if (!context) return;
    const { gymId, prefix, staff } = context;
    await clearStaffImage({ gymId, prefix, staff, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'staff', entityId: Number(staff.id),
      entityName: `${staff.first_name} ${staff.last_name}`,
      previous: { image_url: staff.image_url }, next: { image_url: null },
    });
    res.json(await readStaffForImageAnswer(gymId, staff.id));
  } catch (err) { next(err); }
});

staffRouter.delete('/:id', requireRole('admin'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const actor = resolveRequestActor(tenantCtx);
  const staffRow = await loadStaff(req.params.id, gymId);
  if (!staffRow) return res.status(404).json({ error: 'Staff member not found' });

  try {
    // Same semantics the Team page's Remove had: the Clerk account goes too when
    // this gym was the user's last one, and that must succeed before we soft-delete.
    const membership = await linkedMembership(staffRow);
    if (membership) {
      const blocked = await assertMembershipChange(req, membership, { remove: true });
      if (blocked) return res.status(400).json({ error: blocked });
      await revokeAccess(req, membership, { deleteClerkUser: true });
    }

    await db.query(
      `UPDATE staff SET deleted_at = UTC_TIMESTAMP(), gym_membership_id = NULL, deleted_by = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, actor, req.params.id, gymId],
    );

    recordAudit(req, {
      action: 'delete',
      entityType: 'staff',
      entityId: Number(req.params.id),
    });
    res.status(204).send();
  } catch (err) {
    accessErrorToResponse(err, res, next);
  }
});

/**
 * POST /staff/:id/access — the explicit Invite / Resend Invite of App Access (#3858).
 * Idempotent: not enrolled → grant (an existing Clerk account) or invite;
 * pending invite → resend; active → no-op. Since #3858 this is the only way a
 * staff member gets a login: creating or saving the HR record sends nothing.
 *
 * `email` is the destination the admin confirmed in the dialog. When it is no
 * longer the record's saved email the request is refused (`409 email_changed`)
 * and nothing is sent, so a stale dialog can never invite an address the admin
 * did not see. A pending invitation to an address the record no longer holds is
 * cancelled and the current address invited instead of re-sending the old one.
 */
staffRouter.post('/:id/access', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const staffRow = await loadStaff(req.params.id, gymId);
  if (!staffRow) return res.status(404).json({ error: 'Staff member not found' });
  if (!roleForProfile(staffRow.profile)) {
    return res.status(400).json({ error: `profile must be one of: ${STAFF_PROFILES.join(', ')}` });
  }
  const currentEmail = String(staffRow.email ?? '').trim().toLowerCase();
  const confirmed = req.body?.email;
  if (confirmed !== undefined && confirmed !== null) {
    if (typeof confirmed !== 'string') return res.status(400).json({ error: 'email must be a string' });
    if (confirmed.trim().toLowerCase() !== currentEmail) {
      return res.status(409).json({
        code: 'email_changed',
        error: "The staff member's email has changed. Review the destination address and try again.",
        email: currentEmail,
      });
    }
  }

  try {
    const membership = await linkedMembership(staffRow);
    if (membership && isPendingInvite(membership)) {
      const invitedEmail = String(membership.email ?? '').trim().toLowerCase();
      if (invitedEmail && invitedEmail !== currentEmail) {
        await revokeAccess(req, membership, { deleteClerkUser: false });
        await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [staffRow.id]);
        const access = await grantForStaff(req, staffRow);
        if (access.status === 'error') return res.status(502).json({ error: access.error });
        return res.status(201).json(access);
      }
      const resent = await resendInvitation(req, membership);
      if (resent.status === 'reinvited') return res.json(resent);
      // #3964: the email has a Clerk account now, so there is nobody to invite: drop
      // the placeholder (and its invitation) and grant access to that account.
      await revokeAccess(req, membership, { deleteClerkUser: false });
      await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [staffRow.id]);
      const access = await grantForStaff(req, staffRow);
      if (access.status === 'error') return res.status(502).json({ error: access.error });
      return res.status(201).json(access);
    }
    if (membership) return res.json({ status: 'already_granted' });

    const access = await grantForStaff(req, staffRow);
    if (access.status === 'error') return res.status(502).json({ error: access.error });
    res.status(201).json(access);
  } catch (err) {
    accessErrorToResponse(err, res, next);
  }
});

/**
 * DELETE /staff/:id/access — revoke app access, leaving the HR record untouched.
 * The Clerk account is kept, so access can be granted again later.
 */
staffRouter.delete('/:id/access', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const staffRow = await loadStaff(req.params.id, gymId);
  if (!staffRow) return res.status(404).json({ error: 'Staff member not found' });

  try {
    const membership = await linkedMembership(staffRow);
    if (!membership) return res.status(204).send();

    const blocked = await assertMembershipChange(req, membership, { remove: true });
    if (blocked) return res.status(400).json({ error: blocked });

    await revokeAccess(req, membership, { deleteClerkUser: false });
    await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [staffRow.id]);
    res.status(204).send();
  } catch (err) {
    accessErrorToResponse(err, res, next);
  }
});

/**
 * POST /staff/link — called by the admin app on an invitee's first sign-in
 * (mounted before tenantContext: no membership row exists yet). Materializes
 * the gym_memberships row from the Clerk `gym_invite` metadata.
 */
staffLinkRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  const userId = req.auth?.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const row = await linkGymInvite(userId);
    if (!row) return res.status(404).json({ error: 'No pending staff invitation found.' });
    res.json(row);
  } catch (err) { next(err); }
});
