/**
 * #4060: a Staff member holds one or more HR profiles, and this module is the one
 * place that decides what a selection of profiles is.
 *
 * - `parseStaffProfilesInput()` judges a request's profiles: `profiles` (an
 *   array) or, for a client written before #4060, the single `profile` string.
 *   Absent keeps (on an update), an empty selection or an unknown profile is a
 *   400 and never a coercion, duplicates collapse, and the answer is in the
 *   canonical order of `PROFILE_ROLE_MAP`.
 * - The **primary** profile is the first of that order. It is what
 *   `staff.profile` stores (the list's sort and filter, the legacy single-value
 *   readers) and what decides `gym_memberships.role`; `staff_profiles` holds the
 *   whole selection.
 * - `membershipRoles()` turns a membership's stored role plus its Staff record's
 *   profiles into every role the person holds, which the permission guards
 *   check as a union (`RoleSet`, `infra/permissions.ts`).
 */
import { AppRole, PROFILE_ROLE_MAP, STAFF_PROFILES, roleForProfile } from '../infra/permissions';

/** #4787: the profiles a Member can be assigned to. */
export const ASSIGNABLE_STAFF_PROFILES = ['Personal Trainer', 'Nutritionist'] as const;

export type StaffProfilesInput =
  | { profiles: string[] }
  | { profiles: undefined }
  | { error: string };

const PROFILES_ERROR = `profiles must be a non-empty list of: ${STAFF_PROFILES.join(', ')}`;

/** The canonical order: `PROFILE_ROLE_MAP`'s key order, duplicates removed. */
export function orderStaffProfiles(profiles: readonly string[]): string[] {
  const chosen = new Set(profiles);
  return STAFF_PROFILES.filter((p) => chosen.has(p));
}

export function parseStaffProfilesInput(body: { profiles?: unknown; profile?: unknown }): StaffProfilesInput {
  if (body.profiles !== undefined) {
    if (!Array.isArray(body.profiles) || body.profiles.length === 0) return { error: PROFILES_ERROR };
    if (body.profiles.some((p) => typeof p !== 'string' || !roleForProfile(p))) return { error: PROFILES_ERROR };
    return { profiles: orderStaffProfiles(body.profiles as string[]) };
  }
  if (body.profile !== undefined) {
    if (typeof body.profile !== 'string' || !roleForProfile(body.profile)) return { error: PROFILES_ERROR };
    return { profiles: [body.profile] };
  }
  return { profiles: undefined };
}

/** The primary profile of a (canonically ordered, non-empty) selection. */
export function primaryProfile(profiles: readonly string[]): string {
  return orderStaffProfiles(profiles)[0];
}

/** The roles a selection of profiles grants, primary first, without duplicates. */
export function rolesForProfiles(profiles: readonly string[]): AppRole[] {
  const roles: AppRole[] = [];
  for (const p of orderStaffProfiles(profiles)) {
    const role = PROFILE_ROLE_MAP[p];
    if (role && !roles.includes(role)) roles.push(role);
  }
  return roles;
}

/**
 * The profiles of the live Staff record linked to the `gym_memberships gm` row,
 * as one comma-separated string (NULL when none). Read beside `gm.role`.
 */
export const ROLES_OF_MEMBERSHIP_SQL = `(
  SELECT GROUP_CONCAT(sp.profile ORDER BY sp.id SEPARATOR ',')
    FROM staff s JOIN staff_profiles sp ON sp.staff_id = s.id
   WHERE s.gym_membership_id = gm.id AND s.deleted_at IS NULL
)`;

/** Every role a membership holds: its stored role, then each further profile's. */
export function membershipRoles<R extends string>(role: R, profiles: string | null | undefined): (R | AppRole)[] {
  const out: (R | AppRole)[] = [role];
  for (const r of rolesForProfiles((profiles ?? '').split(',').filter(Boolean))) {
    if (!out.includes(r)) out.push(r);
  }
  return out;
}
