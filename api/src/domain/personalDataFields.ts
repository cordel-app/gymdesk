/**
 * #4781 — which fields of a Staff or Member record each reader receives.
 *
 * Every list says what a reader **may** receive, never what is hidden from them:
 * a column added to `staff` or `members` later is in no list, so nobody receives
 * it until it is declared here. The routers answer through the two functions
 * below; a screen only draws what it was given.
 *
 * A person with several profiles receives the union of their roles' fields, and
 * a superadmin who impersonates receives the impersonated person's (both come
 * with the `RoleSet` of the tenant context).
 */
import type { AppRole, RoleSet } from '../infra/permissions';
import { canSeeMemberHealthNotes } from './memberHealthNotes';

const includesRole = (roles: RoleSet, allowed: readonly AppRole[]) =>
  (typeof roles === 'string' ? [roles] : roles).some((role) => allowed.includes(role));

function pick<T extends Record<string, any>>(row: T, fields: readonly string[]): Partial<T> {
  return Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]])) as Partial<T>;
}

// ── Staff ────────────────────────────────────────────────────────────────────

/** What anyone who can open Staff receives about a colleague. */
const STAFF_WORK_FIELDS = [
  'id', 'gym_id', 'gym_membership_id', 'first_name', 'last_name', 'email', 'mobile_phone',
  'profile_photo_url', 'image_url', 'image_thumbnail_url', 'profile', 'profiles', 'current_status',
  'direct_manager_id', 'direct_manager_name', 'company_email', 'company_phone',
  'working_days', 'work_start_time', 'work_end_time', 'break_duration_minutes',
  'all_centers', 'online_access', 'created_at', 'modified_at',
] as const;

/** Personal and contract data: the Gym Manager's only. */
const STAFF_PERSONAL_FIELDS = [
  'national_id', 'date_of_birth', 'personal_phone', 'emergency_contact', 'emergency_phone', 'notes',
  'employment_status', 'employee_number', 'hire_date', 'contract_end_date', 'contract_days_remaining',
  'termination_date', 'created_by', 'modified_by', 'deleted_at', 'deleted_by',
] as const;

export function canSeeStaffPersonalData(roles: RoleSet): boolean {
  return includesRole(roles, ['admin']);
}

/** A Staff record as this reader receives it. */
export function visibleStaff<T extends Record<string, any>>(row: T, roles: RoleSet): Partial<T> {
  return pick(row, canSeeStaffPersonalData(roles) ? [...STAFF_WORK_FIELDS, ...STAFF_PERSONAL_FIELDS] : STAFF_WORK_FIELDS);
}

// ── Members, as staff read them ──────────────────────────────────────────────

const MEMBER_FIELDS = [
  'id', 'gym_id', 'name', 'first_name', 'last_name', 'clerk_name_sync_pending', 'email', 'phone',
  'deleted_at', 'deleted_by', 'created_at', 'created_by', 'modified_at', 'modified_by',
  'created_by_membership_id', 'modified_by_membership_id', 'clerk_user_id', 'invitation_id', 'invited_at', 'enrolled_at',
  'member_training_plan_id', 'date_of_birth', 'gender', 'emergency_contact', 'notes', 'preferred_locale',
  'image_url', 'image_thumbnail_url', 'welcomed_at', 'default_payment_method', 'location_type', 'access_rights',
  // Calculated on read.
  'account_status', 'enrollment_status', 'payment_status', 'is_new_member', 'access_rights_stored', 'leave_date',
  'assigned_staff',
] as const;

/**
 * #4783: stored columns no reader receives, on purpose. The two dates are set only on a deleted
 * record, which these answers never carry (the Recycle Bin reports them), and `live_email` is a
 * generated copy of `email`. #4784: the hash only serves the complete-number search.
 */
export const MEMBER_UNANSWERED_COLUMNS: readonly string[] = [
  'personal_data_erased_at', 'personal_data_anonymized_at', 'live_email', 'nif_nie_passport_hash',
];

/** The document number and the address: who identifies or invoices the Member. */
const MEMBER_IDENTITY_FIELDS = ['nif_nie_passport', 'address'] as const;

/** #4786: injuries, conditions and limitations: who trains or advises the Member, and the Gym Manager. */
const MEMBER_HEALTH_FIELDS = ['health_notes'] as const;

export function canSeeMemberIdentity(roles: RoleSet): boolean {
  return includesRole(roles, ['admin', 'front_desk']);
}

/** A Member's record as this staff reader receives it. */
export function visibleMember<T extends Record<string, any>>(row: T, roles: RoleSet): Partial<T> {
  return pick(row, [
    ...MEMBER_FIELDS,
    ...(canSeeMemberIdentity(roles) ? MEMBER_IDENTITY_FIELDS : []),
    ...(canSeeMemberHealthNotes(roles) ? MEMBER_HEALTH_FIELDS : []),
  ]);
}

// ── Members, as they read themselves ─────────────────────────────────────────

/** What the Members App receives about the signed-in Member: no staff notes and no internal state. */
const OWN_MEMBER_FIELDS = [
  'id', 'gym_id', 'name', 'first_name', 'last_name', 'email', 'phone', 'clerk_user_id',
  'date_of_birth', 'gender', 'address', 'emergency_contact', 'nif_nie_passport', 'preferred_locale',
  'image_url', 'image_thumbnail_url', 'location_type', 'created_at', 'modified_at', 'enrolled_at',
  'profile_missing_fields', 'already_linked',
] as const;

export function ownMemberView<T extends Record<string, any>>(row: T): Partial<T> {
  return pick(row, OWN_MEMBER_FIELDS);
}
