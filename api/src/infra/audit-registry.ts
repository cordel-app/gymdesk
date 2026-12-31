import { db } from './db';
import { assignmentOfLegacyIdSql } from '../domain/planAssignments';
import { planNameSql } from '../domain/planDisplayName';

export const AUDIT_ACTIONS: string[] = [
  'create', 'update', 'delete', 'soft_delete', 'append',
  'apply_promotion', 'revoke_promotion', 'assign', 'cancel',
  'change_role', 'grant', 'invite', 'reinvite', 'remove',
  'revoke', 'revoke_invite', 'link', 'status_change',
  'impersonation_started', 'impersonation_ended',
  // #640: manual financial interventions on a Billing Event.
  'retry_payment', 'manual_payment', 'waive_payment', 'pay_now',
  // #4896: the payment method of a scheduled Billing Event.
  'change_payment_method',
  // #3571: a Billing Event's payment history (api/billing-event-audit.ts).
  'payment_attempt_created', 'payment_outcome_changed', 'refund_created', 'refund_outcome_changed',
  'billing_event_created', 'billing_event_status_changed',
  // Written by recordAudit() across the API but missing from the filter list.
  'activate', 'deactivate', 'approve', 'reject', 'restore', 'duplicate', 'clone',
  'close', 'complete', 'waive', 'extend_expiration', 'issue_receipt', 'refund_credit',
  'assign_plan', 'assign_new_plan', 'add_member', 'remove_member', 'add_service', 'remove_service',
  'book_recurring_slots', 'update_recurring_slots', 'book_family_recurring_slots',
  // #979: a cancelled event put back on the calendar.
  'reactivate',
  // #4783: the two steps that remove a deleted person's data.
  'erase_personal_data', 'anonymize',
  // #4828 stage 5: the encryption key of a gym's supplier IBANs.
  'key_rotation_started', 'key_rotation_completed', 'key_rotation_failed',
  // #4840: the staff assigned to a Member, and their Permanent mark.
  'staff_assigned', 'staff_unassigned', 'staff_assignment_permanent', 'staff_assignment_not_permanent',
];

interface SimpleEntity {
  kind: 'simple';
  label: string;
  table: string;
  nameColumn: string;
  /** Set when the table uses a non-integer PK (e.g. char(36) gym_id). */
  pkColumn?: string;
}

interface ComposedEntity {
  kind: 'composed';
  label: string;
  resolve: (entityId: string, gymId: string) => Promise<string | null>;
}

interface UnresolvableEntity {
  kind: 'none';
  label: string;
}

type EntityMeta = SimpleEntity | ComposedEntity | UnresolvableEntity;

export const AUDIT_ENTITY_REGISTRY: Record<string, EntityMeta> = {
  gym:                            { kind: 'simple',   label: 'Gyms',                     table: 'gyms',                    nameColumn: 'name', pkColumn: 'id' },
  member:                         { kind: 'simple',   label: 'Members',                  table: 'members',                 nameColumn: 'name' },
  // #3562: one bulk send from Home → Send Mass Communication.
  mass_communication:             { kind: 'simple',   label: 'Mass Communications',      table: 'mass_communications',     nameColumn: 'title' },
  gym_user:                       { kind: 'simple',   label: 'Users',                    table: 'gym_memberships',         nameColumn: 'name' },
  membership_plan:                { kind: 'simple',   label: 'Membership Plans',         table: 'membership_plans',        nameColumn: 'name' },
  training_plan:                  { kind: 'simple',   label: 'Training Plans',           table: 'member_training_plans',   nameColumn: 'name' },
  training_plan_template:         { kind: 'simple',   label: 'Training Plan Templates',  table: 'training_plan_templates', nameColumn: 'name' },
  workout_template:               { kind: 'simple',   label: 'Workout Templates',        table: 'workout_templates',       nameColumn: 'name' },
  workout:                        { kind: 'simple',   label: 'Workouts',                 table: 'workouts',                nameColumn: 'name' },
  exercise:                       { kind: 'simple',   label: 'Exercises',                table: 'exercise_catalogue',      nameColumn: 'name' },
  // #1368 stage 3: the global muscle catalogue, administered from Cordel.
  muscle:                         { kind: 'simple',   label: 'Muscles',                  table: 'muscles',                 nameColumn: 'name' },
  class_type:                     { kind: 'simple',   label: 'Class Types',              table: 'class_types',             nameColumn: 'name' },
  promotion:                      { kind: 'simple',   label: 'Promotions',               table: 'promotions',              nameColumn: 'name' },
  family:                         { kind: 'simple',   label: 'Families',                 table: 'families',                nameColumn: 'name' },
  center:                         { kind: 'simple',   label: 'Centers',                  table: 'centers',                 nameColumn: 'name' },
  space:                          { kind: 'simple',   label: 'Spaces',                   table: 'spaces',                  nameColumn: 'name' },
  // #636: Cordel-level catalogue, administered outside any one gym.
  payment_provider:               { kind: 'simple',   label: 'Payment Providers',        table: 'payment_providers',       nameColumn: 'name' },

  // #1663: Cordel-level catalogue of payment methods.
  base_payment_method:            { kind: 'simple',   label: 'Base Payment Methods',     table: 'base_payment_methods',    nameColumn: 'code' },

  // #3328: Cordel-level catalogue of meals.
  base_meal:                      { kind: 'simple',   label: 'Base Meals',               table: 'base_meals',              nameColumn: 'name' },

  // #1822: Cordel-level templates of the Products a new gym starts with.
  base_product:                   { kind: 'simple',   label: 'Base Products',            table: 'base_products',           nameColumn: 'name' },

  // #675: every entity with a Details view deep-links into the Audit Log filtered
  // by entity_type. These types were already written by recordAudit() but had no
  // registry entry, so they resolved no name and were absent from the filter's
  // entity-type dropdown — which is what the deep link preselects.
  activity_type:                  { kind: 'simple',   label: 'Activity Types',           table: 'activity_types',          nameColumn: 'name' },
  theme:                          { kind: 'simple',   label: 'Themes',                   table: 'themes',                  nameColumn: 'name' },
  tax_rate:                       { kind: 'simple',   label: 'Tax Rates',                table: 'tax_rates',               nameColumn: 'name' },
  // #4833: Finance → Expenses. A line, a payment or a document is audited on its expense.
  expense:                        { kind: 'simple',   label: 'Expenses',                 table: 'expenses',                nameColumn: 'name' },
  recurring_expense:              { kind: 'simple',   label: 'Recurring Expenses',       table: 'recurring_expenses',      nameColumn: 'name' },
  expense_category:               { kind: 'simple',   label: 'Expense Categories',       table: 'expense_categories',      nameColumn: 'name' },
  supplier:                       { kind: 'simple',   label: 'Suppliers',                table: 'suppliers',               nameColumn: 'name' },
  supplier_bank_account:          { kind: 'simple',   label: 'Supplier Bank Accounts',   table: 'supplier_bank_accounts',  nameColumn: 'account_holder' },
  // #4828 stage 5: a gym has one current key, so its rows carry the gym's id and name.
  gym_encryption_key:             { kind: 'simple',   label: 'Gym Encryption Keys',      table: 'gyms',                    nameColumn: 'name', pkColumn: 'id' },
  // #4860: the same, for the key of the gym's MONEI credentials.
  gym_payment_token_key:          { kind: 'simple',   label: 'Gym Payment Token Keys',   table: 'gyms',                    nameColumn: 'name', pkColumn: 'id' },
  product:                        { kind: 'simple',   label: 'Products',                 table: 'products',                nameColumn: 'name' },
  professional_service:           { kind: 'simple',   label: 'Professional Services',    table: 'professional_services',   nameColumn: 'name' },
  nutrition_library_item:         { kind: 'simple',   label: 'Nutrition Library',        table: 'nutrition_library_items', nameColumn: 'name' },
  // #947: the Nutrition Library's two goal catalogues. Each has a Details view
  // with a View Audit Log link, which filters on these two types.
  personal_goal:                  { kind: 'simple',   label: 'Personal Goals',           table: 'personal_goal_catalogue',          nameColumn: 'name' },
  nutrition_goal:                 { kind: 'simple',   label: 'Nutrition Goals',          table: 'nutrition_goal_catalogue',         nameColumn: 'name' },

  // #948 §4: an assignment has no name of its own — it is a member and the goal
  // they hold, so the entry resolves the pair the way `user_membership` does.
  member_personal_goal: {
    kind: 'composed', label: 'Assigned Personal Goals',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; goal_name: string }>(
        `SELECT m.name AS member_name, pg.name AS goal_name
         FROM member_personal_goals mpg
         JOIN members m ON m.id = mpg.member_id
         JOIN personal_goal_catalogue pg ON pg.id = COALESCE(mpg.base_personal_goal_id, mpg.personal_goal_id)
         WHERE mpg.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].member_name} — ${rows[0].goal_name}`;
    },
  },
  nutrition_plan_template:        { kind: 'simple',   label: 'Nutrition Plan Templates', table: 'nutrition_plan_templates', nameColumn: 'name' },
  member_nutrition_plan:          { kind: 'simple',   label: 'Nutrition Plans',          table: 'member_nutrition_plans',  nameColumn: 'name' },

  // #4746
  staff_reminder:                 { kind: 'simple',   label: 'Staff Reminders',          table: 'staff_reminders',         nameColumn: 'summary' },

  staff: {
    kind: 'composed', label: 'Staff',
    resolve: async (id) => {
      const { rows } = await db.query<{ first_name: string; last_name: string }>(
        'SELECT first_name, last_name FROM staff WHERE id = ?',
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].first_name} ${rows[0].last_name}`.trim();
    },
  },

  user_membership: {
    kind: 'composed', label: 'Memberships',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; plan_name: string }>(
        `SELECT m.name AS member_name, ${planNameSql('mp')} AS plan_name
         FROM plan_snapshots pa
         JOIN members m ON m.id = pa.member_id
         LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
         WHERE ${assignmentOfLegacyIdSql('?')}`,
        [id],
      );
      if (!rows[0]) return null;
      return rows[0].plan_name
        ? `${rows[0].member_name} — ${rows[0].plan_name}`
        : rows[0].member_name;
    },
  },

  class_session: {
    kind: 'composed', label: 'Class Sessions',
    resolve: async (id) => {
      const { rows } = await db.query<{ class_type_name: string; starts_at: string }>(
        `SELECT at.name AS class_type_name, ce.starts_at
         FROM calendar_events ce
         JOIN activity_types at ON at.id = ce.activity_type_id
         WHERE ce.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      const date = String(rows[0].starts_at).slice(0, 16).replace('T', ' ');
      return `${rows[0].class_type_name} ${date}`;
    },
  },

  purchase:                       { kind: 'simple',   label: 'Purchases',                table: 'purchases',               nameColumn: 'name' },
  product_set: {
    kind: 'composed', label: 'Product Sets',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; id: number }>(
        `SELECT m.name AS member_name, ps.id
         FROM product_sets ps
         JOIN members m ON m.id = ps.owner_member_id
         WHERE ps.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].member_name} — #${rows[0].id}`;
    },
  },

  billing_event: {
    kind: 'composed', label: 'Billing Events',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; event_type: string }>(
        `SELECT m.name AS member_name, be.event_type
         FROM billing_events be
         LEFT JOIN members m ON m.id = be.member_id
         WHERE be.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return rows[0].member_name
        ? `${rows[0].member_name} — ${rows[0].event_type}`
        : rows[0].event_type;
    },
  },

  member_training_plan: {
    kind: 'composed', label: 'Plan Assignments',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; plan_name: string }>(
        `SELECT m.name AS member_name, mtp.name AS plan_name
         FROM member_training_plans mtp
         JOIN members m ON m.id = mtp.member_id
         WHERE mtp.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].member_name} — ${rows[0].plan_name}`;
    },
  },

  user_class_package: {
    kind: 'composed', label: 'Class Packages',
    resolve: async (id) => {
      const { rows } = await db.query<{ member_name: string; package_name: string }>(
        `SELECT m.name AS member_name, cp.name AS package_name
         FROM user_class_packages ucp
         JOIN members m ON m.id = ucp.member_id
         JOIN class_packages cp ON cp.id = ucp.class_package_id
         WHERE ucp.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].member_name} — ${rows[0].package_name}`;
    },
  },

  member_centers: {
    kind: 'composed', label: 'Member Centers',
    resolve: async (_id, gymId) => {
      // member_centers has no single PK; entity_id carries member_id in practice
      const { rows } = await db.query<{ member_name: string; center_name: string }>(
        `SELECT m.name AS member_name, c.name AS center_name
         FROM member_centers mc
         JOIN members m ON m.id = mc.member_id
         JOIN centers c ON c.id = mc.center_id
         WHERE mc.gym_id = ? AND mc.member_id = ?
         LIMIT 1`,
        [gymId, _id],
      );
      if (!rows[0]) return null;
      return `${rows[0].member_name} — ${rows[0].center_name}`;
    },
  },

  training_plan_template_workout: {
    kind: 'composed', label: 'Template Workouts',
    resolve: async (id) => {
      const { rows } = await db.query<{ template_name: string; workout_name: string }>(
        `SELECT tpt.name AS template_name, wt.name AS workout_name
         FROM training_plan_template_workouts tptw
         JOIN training_plan_templates tpt ON tpt.id = tptw.training_plan_template_id
         JOIN workout_templates wt ON wt.id = tptw.workout_template_id
         WHERE tptw.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return `${rows[0].template_name} — ${rows[0].workout_name}`;
    },
  },

  feature_flag: { kind: 'none', label: 'Feature Flags' },
  trainer_availability: { kind: 'none', label: 'Trainer Availability' },
  workout_template_block: { kind: 'none', label: 'Workout Template Blocks' },
  workout_template_exercise: { kind: 'none', label: 'Workout Template Exercises' },
  workout_block: { kind: 'none', label: 'Workout Blocks' },
  workout_exercise: { kind: 'none', label: 'Workout Exercises' },
  superadmin: { kind: 'none', label: 'Superadmins' },
  website_api_key: { kind: 'none', label: 'Website API Key' },
  // #709: a Clerk login account (platform-level; entity_name is the email).
  clerk_account: { kind: 'none', label: 'Login Accounts' },
};

export async function resolveEntityName(
  entityType: string,
  entityId: string | null,
  gymId: string,
): Promise<string | null> {
  if (!entityId) return null;
  const meta = AUDIT_ENTITY_REGISTRY[entityType];
  if (!meta || meta.kind === 'none') return null;

  try {
    if (meta.kind === 'simple') {
      const pkCol = meta.pkColumn ?? 'id';
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT ${meta.nameColumn} FROM ${meta.table} WHERE ${pkCol} = ?`,
        [entityId],
      );
      return (rows[0]?.[meta.nameColumn] as string) ?? null;
    }
    return await meta.resolve(entityId, gymId);
  } catch {
    return null;
  }
}

/** FK columns whose values can be enriched with a resolved name. */
const FK_MAP: Record<string, { table: string; nameColumn: string }> = {
  gym_id:                     { table: 'gyms',                    nameColumn: 'name' },
  member_id:                  { table: 'members',                 nameColumn: 'name' },
  membership_plan_id:         { table: 'membership_plans',        nameColumn: 'name' },
  training_plan_id:           { table: 'member_training_plans',   nameColumn: 'name' },
  training_plan_template_id:  { table: 'training_plan_templates', nameColumn: 'name' },
  workout_template_id:        { table: 'workout_templates',       nameColumn: 'name' },
  class_type_id:              { table: 'class_types',             nameColumn: 'name' },
  exercise_id:                { table: 'exercise_catalogue',      nameColumn: 'name' },
  center_id:                  { table: 'centers',                 nameColumn: 'name' },
  space_id:                   { table: 'spaces',                  nameColumn: 'name' },
  promotion_id:               { table: 'promotions',              nameColumn: 'name' },
  // #980 §11: an occurrence's trainer, activity and professional service are
  // edited from the event itself, so the audit row has to read
  // `John Smith → Jane Smith` rather than two membership ids.
  trainer_membership_id:      { table: 'gym_memberships',         nameColumn: 'name' },
  activity_type_id:           { table: 'activity_types',          nameColumn: 'name' },
  professional_service_id:    { table: 'professional_services',   nameColumn: 'name' },
};

/**
 * Enrich a raw DB-row payload: replace `foo_id: value` with
 * `foo: { id: value, name: "<resolved>" }` for known FK columns.
 * Unknown columns are passed through unchanged.
 */
export async function enrichPayload(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const fkJobs: Array<{ col: string; id: unknown; table: string; nameColumn: string }> = [];

  for (const [key, value] of Object.entries(payload)) {
    const fk = FK_MAP[key];
    if (fk && value != null) {
      fkJobs.push({ col: key.slice(0, -3), id: value, ...fk }); // strip trailing "_id"
    } else {
      result[key] = value;
    }
  }

  await Promise.all(
    fkJobs.map(async ({ col, id, table, nameColumn }) => {
      try {
        const { rows } = await db.query<Record<string, unknown>>(
          `SELECT ${nameColumn} FROM ${table} WHERE id = ?`,
          [id],
        );
        result[col] = { id, name: (rows[0]?.[nameColumn] as string) ?? null };
      } catch {
        result[`${col}_id`] = id;
      }
    }),
  );

  return result;
}
