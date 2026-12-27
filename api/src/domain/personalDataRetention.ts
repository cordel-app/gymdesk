/**
 * #4783 — what is removed from a deleted Member or Staff record, and when.
 *
 * Two steps, counted from `deleted_at`:
 *  - **erase** (90 days): the personal data nobody needs any more. The record can no longer
 *    be restored; the Gym Manager still sees who it was in the Recycle Bin.
 *  - **anonymize** (5 years): who the person was, in the record and in the audit log.
 *
 * Payments, invoices, receipts and tax records keep the data they were issued with and are
 * never touched. This module is pure: the periods, which column belongs to which step, and how
 * an audit entry loses a person's values. `api/personal-data-retention.ts` runs it.
 */
import { positiveInteger } from './internalRunRateLimit';

// ── Periods ──────────────────────────────────────────────────────────────────

export interface RetentionConfig {
  /** Whether the job may remove anything. Off unless the variable is exactly `true`. */
  enabled: boolean;
  eraseAfterDays: number;
  anonymizeAfterYears: number;
}

export function retentionConfig(env: Record<string, string | undefined> = process.env): RetentionConfig {
  return {
    enabled: env.PERSONAL_DATA_RETENTION_ENABLED === 'true',
    eraseAfterDays: positiveInteger(env.PERSONAL_DATA_ERASE_AFTER_DAYS, 90),
    anonymizeAfterYears: positiveInteger(env.PERSONAL_DATA_ANONYMIZE_AFTER_YEARS, 5),
  };
}

/** The day a deleted record stops being restorable; `null` while the job is off or once it is erased. */
export function restorableUntil(
  deletedAt: Date | string | null, erasedAt: Date | string | null, config: RetentionConfig,
): string | null {
  if (!config.enabled || !deletedAt || erasedAt) return null;
  const at = new Date(deletedAt);
  at.setUTCDate(at.getUTCDate() + config.eraseAfterDays);
  return at.toISOString();
}

// ── Columns ──────────────────────────────────────────────────────────────────

export type PersonKind = 'member' | 'staff';
export const PERSON_TABLES = { member: 'members', staff: 'staff' } as const;

interface PersonColumns {
  /** Set to NULL by the first step. */
  erase: readonly string[];
  /** Replaced or set to NULL by the second step. */
  anonymize: readonly string[];
  /** Kept: ids, dates, states and settings that say nothing about who the person was. */
  keep: readonly string[];
}

/**
 * Every column of both tables is in exactly one list (gate:
 * `personal-data-retention.test.ts`), so a column added later must be classified here.
 */
export const PERSON_COLUMNS: Record<PersonKind, PersonColumns> = {
  member: {
    erase: [
      'image_url', 'image_thumbnail_url', 'notes', 'health_notes', 'emergency_contact', 'address', 'date_of_birth', 'gender',
      // The login and the invitation only serve a record that can be restored.
      'clerk_user_id', 'invitation_id',
    ],
    anonymize: ['name', 'first_name', 'last_name', 'email', 'phone', 'nif_nie_passport', 'nif_nie_passport_hash'],
    keep: [
      'id', 'gym_id', 'clerk_name_sync_pending', 'deleted_at', 'deleted_by', 'created_at', 'created_by',
      'modified_at', 'modified_by', 'created_by_membership_id', 'modified_by_membership_id',
      // Emptied by its foreign key when the training plans are deleted.
      'member_training_plan_id',
      'preferred_locale', 'invited_at', 'enrolled_at', 'access_rights', 'welcomed_at',
      'default_payment_method', 'location_type',
      'personal_data_erased_at', 'personal_data_anonymized_at',
      // Generated from `email`; NULL once the record is erased.
      'live_email',
    ],
  },
  staff: {
    erase: [
      'image_url', 'image_thumbnail_url', 'profile_photo_url', 'notes', 'emergency_contact', 'emergency_phone',
      'date_of_birth',
    ],
    anonymize: [
      'first_name', 'last_name', 'email', 'mobile_phone', 'personal_phone', 'national_id', 'national_id_hash',
      'company_email', 'company_phone', 'employee_number',
    ],
    keep: [
      'id', 'gym_id', 'gym_membership_id', 'profile', 'employment_status', 'current_status', 'hire_date',
      'contract_end_date', 'termination_date', 'direct_manager_id', 'working_days', 'work_start_time',
      'work_end_time', 'break_duration_minutes', 'deleted_at', 'deleted_by', 'created_at', 'created_by',
      'modified_at', 'modified_by', 'created_by_clerk_user_id', 'modified_by_clerk_user_id',
      'all_centers', 'online_access', 'personal_data_erased_at', 'personal_data_anonymized_at',
    ],
  },
};

/** What stands where a person's name or value was. */
export const ANONYMIZED = '[anonymized]';

/** The values the second step writes: the NOT NULL columns get a placeholder, the rest NULL. */
export function anonymizedColumns(kind: PersonKind, id: number): Record<string, string | null> {
  const placeholders: Record<string, string> = {
    name: ANONYMIZED, first_name: ANONYMIZED, last_name: '',
    // `.invalid` is reserved (RFC 2606): no message can ever be delivered to it.
    email: `anonymized-${kind}-${id}@example.invalid`,
  };
  return Object.fromEntries(PERSON_COLUMNS[kind].anonymize.map((c) => [c, placeholders[c] ?? null]));
}

/**
 * The Member's training, nutrition, goal and progress records, and the links and devices of
 * their login: deleted by the first step, in an order their foreign keys accept (their own
 * content cascades).
 */
export const MEMBER_RECORD_TABLES = [
  'workout_block_logs', 'exercise_logs', 'member_workout_selections', 'member_standalone_exercises',
  'nutrition_logs', 'nutrition_requirement_logs',
  'member_training_plans', 'member_nutrition_plans', 'member_personal_goals',
  'member_account_links', 'member_device_tokens', 'member_staff_assignments',
] as const;

/** Assigned records whose audit entries describe the person's health: entity type → table. */
export const HEALTH_AUDIT_ENTITIES = {
  training_plan: 'member_training_plans',
  member_nutrition_plan: 'member_nutrition_plans',
  member_personal_goal: 'member_personal_goals',
} as const;

/** Plan statuses that mean the Member still has a plan (`ENROLLMENT_STATUS_RANK_SQL` below its last rank). */
export const PLAN_IN_FORCE_STATUSES: readonly string[] = [
  'active', 'to_be_canceled', 'paused', 'active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately',
];

export type RetentionSkip = 'active_plan' | 'open_debt';

export function retentionSkip(planStatus: string | null, hasDebt: boolean): RetentionSkip | null {
  if (planStatus && PLAN_IN_FORCE_STATUSES.includes(planStatus)) return 'active_plan';
  return hasDebt ? 'open_debt' : null;
}

// ── Audit entries ────────────────────────────────────────────────────────────

export interface AuditRow {
  id: number;
  entity_type: string;
  entity_id: string | null;
  entity_name: string | null;
  actor_name: string | null;
  ip: string | null;
  user_agent: string | null;
  previous_values: unknown;
  new_values: unknown;
}

export interface AuditPerson {
  kind: PersonKind;
  id: number;
  /** Every name the person had. */
  names: readonly string[];
  /** The names nobody else in the gym has: the only ones that identify them outside their own entries. */
  uniqueNames: readonly string[];
  /** Emails and document numbers, matched inside longer texts too. */
  contacts: readonly string[];
  /** The contacts no other record of the gym holds: somebody erased may have registered again with theirs. */
  uniqueContacts: readonly string[];
  /** `entity_type:id` of their deleted training, nutrition and goal records. */
  healthEntities: ReadonlySet<string>;
}

/** The separator `AUDIT_ENTITY_REGISTRY` puts after the Member's name: `Ana López — Basic`. */
const NAME_SEPARATOR = ' — ';

function redactText(text: string, names: readonly string[], contacts: readonly string[]): string {
  let out = text;
  for (const name of names) {
    if (out === name) return ANONYMIZED;
    if (out.startsWith(name + NAME_SEPARATOR)) out = ANONYMIZED + out.slice(name.length);
  }
  for (const c of contacts) out = out.split(c).join(ANONYMIZED);
  return out;
}

function refersToMember(value: unknown, id: number): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, any>;
  const ref = v.member && typeof v.member === 'object' ? v.member.id : v.member_id;
  return ref != null && Number(ref) === id;
}

function redactValue(value: unknown, names: readonly string[], contacts: readonly string[], personalKeys: ReadonlySet<string>): unknown {
  if (typeof value === 'string') return redactText(value, names, contacts);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, names, contacts, personalKeys));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      k, personalKeys.has(k) && v != null && v !== '' ? ANONYMIZED : redactValue(v, names, contacts, personalKeys),
    ]));
  }
  return value;
}

/** The entry's columns with the person's values removed, or `null` when it holds none. */
export function redactAuditRow(row: AuditRow, person: AuditPerson): Partial<AuditRow> | null {
  const own = row.entity_type === person.kind && row.entity_id === String(person.id);
  const linked = person.kind === 'member'
    && (refersToMember(row.previous_values, person.id) || refersToMember(row.new_values, person.id));
  const health = person.healthEntities.has(`${row.entity_type}:${row.entity_id}`)
    || (linked && row.entity_type in HEALTH_AUDIT_ENTITIES);
  const names = own || linked || health ? person.names : person.uniqueNames;
  const contacts = own || linked || health ? person.contacts : person.uniqueContacts;
  const personalKeys = new Set(own ? [...PERSON_COLUMNS[person.kind].erase, ...PERSON_COLUMNS[person.kind].anonymize] : []);

  const values = (v: unknown) => {
    if (v == null) return v;
    // A goal's target or a plan's notes are the person's health data, whatever the key.
    if (health) return { anonymized: true };
    return redactValue(v, names, contacts, personalKeys);
  };
  const next: Partial<AuditRow> = {
    entity_name: own && row.entity_name ? ANONYMIZED : row.entity_name && redactText(row.entity_name, names, contacts),
    previous_values: values(row.previous_values),
    new_values: values(row.new_values),
    actor_name: row.actor_name, ip: row.ip, user_agent: row.user_agent,
  };
  // What the person did themselves names them too; a superadmin acting as them keeps their own name.
  if (row.actor_name && person.uniqueNames.includes(row.actor_name)) {
    Object.assign(next, { actor_name: ANONYMIZED, ip: null, user_agent: null });
  } else {
    for (const name of person.uniqueNames) {
      const suffix = `(impersonating ${name})`;
      if (row.actor_name?.endsWith(suffix)) {
        next.actor_name = `${row.actor_name.slice(0, -suffix.length)}(impersonating ${ANONYMIZED})`;
      }
    }
  }
  const changed = (Object.keys(next) as (keyof AuditRow)[])
    .filter((k) => JSON.stringify(next[k] ?? null) !== JSON.stringify(row[k] ?? null));
  return changed.length ? Object.fromEntries(changed.map((k) => [k, next[k]])) as Partial<AuditRow> : null;
}
