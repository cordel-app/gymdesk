export type AppRole =
  | 'admin'
  | 'trainer_performance'
  | 'front_desk'
  | 'accountant'
  | 'nutritionist'
  | 'member';

export type AppModule =
  | 'MEMBERS'
  | 'CALENDAR'
  | 'ORGANIZATION'
  | 'TRAINING'
  | 'NUTRITION'
  | 'FINANCIALS'
  | 'PAYMENTS'
  | 'SYSTEM'
  | 'CORDEL';

export type PermissionLevel = 'RW' | 'R' | 'R_ASSIGNED' | 'RW_ASSIGNED' | 'R_OWN' | 'NONE';

// #611: must equal api/src/infra/permissions.ts cell for cell (= the #156 spec; CALENDAR from
// #247/#614). The API enforces access; this copy only drives menus and page controls.
// src/test/permission-matrix-parity.test.ts fails on any drift.
export const PERMISSION_MATRIX: Record<AppModule, Record<AppRole, PermissionLevel>> = {
  MEMBERS:      { admin: 'RW', trainer_performance: 'R_ASSIGNED',  front_desk: 'RW',   accountant: 'NONE', nutritionist: 'R_ASSIGNED', member: 'R_OWN' },
  CALENDAR:     { admin: 'RW', trainer_performance: 'RW',          front_desk: 'RW',   accountant: 'NONE', nutritionist: 'R',          member: 'NONE'  },
  ORGANIZATION: { admin: 'RW', trainer_performance: 'R',           front_desk: 'R',    accountant: 'NONE', nutritionist: 'R',          member: 'NONE'  },
  TRAINING:     { admin: 'RW', trainer_performance: 'RW',          front_desk: 'R',    accountant: 'NONE', nutritionist: 'R_ASSIGNED', member: 'R_OWN' },
  NUTRITION:    { admin: 'RW', trainer_performance: 'R_ASSIGNED',  front_desk: 'NONE', accountant: 'NONE', nutritionist: 'RW_ASSIGNED', member: 'R_OWN' },
  FINANCIALS:   { admin: 'RW', trainer_performance: 'NONE',        front_desk: 'R',    accountant: 'R',    nutritionist: 'NONE',       member: 'NONE'  },
  PAYMENTS:     { admin: 'RW', trainer_performance: 'NONE',        front_desk: 'RW',   accountant: 'R',    nutritionist: 'NONE',       member: 'R_OWN' },
  SYSTEM:       { admin: 'RW', trainer_performance: 'NONE',        front_desk: 'NONE', accountant: 'NONE', nutritionist: 'NONE',       member: 'NONE'  },
  CORDEL:       { admin: 'NONE',trainer_performance: 'NONE',       front_desk: 'NONE', accountant: 'NONE', nutritionist: 'NONE',       member: 'NONE'  },
};

/**
 * #1070: the API's `FEATURE_PERMISSION_OVERRIDES`, mirrored for menus and page
 * controls exactly as the matrix above is (#611) —
 * `api/src/test/feature-permission-overrides.unit.test.ts` fails on any drift.
 *
 * An override is declared per **feature key** and replaces the module's cell for
 * that one feature: it is matched on the exact key and never on an ancestor, so
 * `nutrition.personal_goals` says nothing about the rest of `nutrition`. The API
 * enforces it (`requireFeatureAccess` / `requireFeatureWrite`); this copy only
 * decides which controls a page offers.
 */
export const FEATURE_PERMISSION_OVERRIDES: Record<string, Partial<Record<AppRole, PermissionLevel>>> = {
  'nutrition.personal_goals': { trainer_performance: 'RW' },
  'calendar.staff_communications': { nutritionist: 'RW' },
  // #1390: Send Communication to one Member. Admin and Front Desk already write
  // Members; Trainers and the Nutritionist are R_ASSIGNED/read there and may still send.
  'membership.staff_communications': { trainer_performance: 'RW',  nutritionist: 'RW' },
  // #4786: a Member's Health notes. Trainers and Nutritionists write this one field of a record
  // that is otherwise read-only for them; Front Desk, who writes the record, does not receive it.
  'membership.health_notes': { trainer_performance: 'RW', nutritionist: 'RW', front_desk: 'NONE' },
};

/**
 * #4060: one role, or every role a person holds through their staff profiles
 * (`GymOption.roles`). A check on a set passes when any role in it passes — the
 * API's `RoleSet` rule, so a page offers exactly what the guards allow.
 */
export type RoleSet = AppRole | readonly AppRole[];

/** Every role of a gym option (`GymOption.roles`, else its one `role`). */
export function gymRoles(gym: { role: AppRole; roles?: readonly AppRole[] | null }): readonly AppRole[] {
  return gym.roles && gym.roles.length > 0 ? gym.roles : [gym.role];
}

const rolesOf = (roles: RoleSet): readonly AppRole[] => (typeof roles === 'string' ? [roles] : roles);

/** The level a feature key overrides for a role, or `null` when it inherits. */
export function featurePermissionOverride(
  featureKey: string | undefined,
  role: AppRole,
): PermissionLevel | null {
  if (!featureKey) return null;
  return FEATURE_PERMISSION_OVERRIDES[featureKey]?.[role] ?? null;
}

/** The level that actually applies: the feature's own override, else the module's. */
export function getFeaturePermission(
  role: AppRole,
  module: AppModule,
  featureKey?: string,
): PermissionLevel {
  return featurePermissionOverride(featureKey, role) ?? PERMISSION_MATRIX[module][role];
}

export function canAccessFeature(roles: RoleSet, module: AppModule, featureKey?: string): boolean {
  return rolesOf(roles).some((role) => {
    const level = getFeaturePermission(role, module, featureKey);
    return level !== 'NONE' && level !== 'R_OWN';
  });
}

export function canWriteFeature(roles: RoleSet, module: AppModule, featureKey?: string): boolean {
  return rolesOf(roles).some((role) => {
    const level = getFeaturePermission(role, module, featureKey);
    return level === 'RW' || level === 'RW_ASSIGNED';
  });
}

export function canAccessModule(roles: RoleSet, module: AppModule): boolean {
  return rolesOf(roles).some((role) => {
    const level = PERMISSION_MATRIX[module][role];
    return level !== 'NONE' && level !== 'R_OWN';
  });
}

export function canWriteModule(roles: RoleSet, module: AppModule): boolean {
  return rolesOf(roles).some((role) => {
    const level = PERMISSION_MATRIX[module][role];
    return level === 'RW' || level === 'RW_ASSIGNED';
  });
}

export const ASSIGNABLE_ROLES: AppRole[] = [
  'admin',
  'trainer_performance',
  'front_desk',
  'accountant',
  'nutritionist',
];

/**
 * #592: mirrors api/src/infra/permissions.ts PROFILE_ROLE_MAP — the RBAC role a
 * Staff record's login receives is fixed by its HR profile. Frontend uses it only
 * for the hint next to the Profile select; the backend is the source of truth.
 */
export const PROFILE_ROLE_MAP: Record<string, AppRole> = {
  'Gym Manager': 'admin',
  'Personal Trainer': 'trainer_performance',
  'Front Desk': 'front_desk',
  'Accountant': 'accountant',
  'Nutritionist': 'nutritionist',
};
