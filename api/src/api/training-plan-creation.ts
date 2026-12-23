import { Tx } from '../infra/db';
import { copyWorkoutTranslationsFromTemplate } from '../domain/workoutTranslations';
import { copyTrainingPlanTranslationsFromTemplate } from '../domain/trainingPlanTranslations';

/**
 * #67: the create-personalized-plan transaction, extracted from
 * member-training-plans.ts so the gym-level /training-plans endpoint and the
 * member-scoped assignment endpoint share one implementation. Clones the full
 * template hierarchy (template_id given) or creates an empty plan (template_id
 * null), writes the member_training_plans history row, and repoints
 * members.member_training_plan_id at the newest assignment. Runs inside the
 * caller's transaction so callers can compose it (e.g. expire-existing-plans
 * first, then create).
 */

export type CreateTrainingPlanArgs = {
  gymId: string;
  memberId: string | number;
  gymMembershipId: number | null;
  /** #1182: the plain-text actor snapshot written to `created_by` (`resolveRequestActor()`). */
  actor: string | null;
  templateId: number | null;
  name: string | null; // required by callers when templateId is null
  description: string | null | undefined; // undefined/null -> inherit template's when cloning
  /** #4723: the gym's own today (`gymLocalToday()`): an assigned plan never starts on another day. */
  startDate: string;
  validTo: string | null;
  /** #2573: true once staff confirmed that an existing active plan is superseded. */
  confirmReplace?: boolean;
  /**
   * #4723: when the member has an active plan and nothing is confirmed, create the plan as a Draft
   * instead of refusing. The active plan is untouched; `POST /activate` with `confirm` supersedes it.
   */
  draftIfActive?: boolean;
};

/** `mtpId` is null for a plan created as a Draft: the assignment row is written on activation. */
export type CreateTrainingPlanResult = {
  planId: number; mtpId: number | null; planName: string; status: 'active' | 'draft'; activePlans: ActivePlan[];
};

export type ActivePlan = { id: number; name: string };

/**
 * The member's active plans, locked under the member row (so two concurrent assignments
 * serialise), latest first: the order `GET /me/training-plans` shows them in.
 */
export async function lockActivePlansTx(tx: Tx, gymId: string, memberId: string | number): Promise<ActivePlan[]> {
  await tx.query('SELECT id FROM members WHERE id = ? AND gym_id = ? FOR UPDATE', [memberId, gymId]);
  const { rows } = await tx.query(
    `SELECT id, name FROM training_plans WHERE member_id = ? AND gym_id = ? AND status = 'active'
     ORDER BY created_at DESC, id DESC FOR UPDATE`,
    [memberId, gymId],
  );
  return rows.map((r: any) => ({ id: r.id, name: r.name }));
}

/** The one refusal of an unconfirmed activation (#2573, #4723). `plans[0]` is the plan it names. */
export function activePlanExistsError(plans: ActivePlan[]): Error {
  return Object.assign(new Error('Member already has an active training plan'), {
    status: 409, code: 'active_plan_exists', current_plan: plans[0], active_count: plans.length,
  });
}

/** The JSON body of an error thrown by the assignment and activation transactions. */
export function trainingPlanErrorBody(err: any): Record<string, unknown> {
  return { error: err.message, code: err.code, current_plan: err.current_plan, active_count: err.active_count };
}

/**
 * #2573: a Member holds at most one active Assigned Training Plan. Locks the member row, then either refuses with `409 active_plan_exists`
 * (no confirmation) or completes the active plan(s): `end_date` = the day before the new start
 * (never before the plan's own start), history kept. Runs in the caller's transaction.
 */
export async function supersedeActivePlansTx(
  tx: Tx, gymId: string, memberId: string | number, actor: string | null, startDate: string, confirm: boolean,
): Promise<number[]> {
  const plans = await lockActivePlansTx(tx, gymId, memberId);
  if (plans.length === 0) return [];
  if (!confirm) throw activePlanExistsError(plans);
  const ids = plans.map((p) => p.id);
  const marks = ids.map(() => '?').join(',');
  await tx.query(
    `UPDATE training_plans SET status = 'completed',
            end_date = GREATEST(COALESCE(start_date, DATE_SUB(?, INTERVAL 1 DAY)), DATE_SUB(?, INTERVAL 1 DAY)),
            modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE id IN (${marks}) AND gym_id = ?`,
    [startDate, startDate, actor, ...ids, gymId],
  );
  await tx.query(
    `UPDATE member_training_plans SET status = 'completed',
            end_date = GREATEST(COALESCE(start_date, DATE_SUB(?, INTERVAL 1 DAY)), DATE_SUB(?, INTERVAL 1 DAY))
     WHERE training_plan_id IN (${marks}) AND gym_id = ? AND status = 'active'`,
    [startDate, startDate, ...ids, gymId],
  );
  return ids;
}

export async function createTrainingPlanTx(tx: Tx, args: CreateTrainingPlanArgs): Promise<CreateTrainingPlanResult & { supersededIds: number[] }> {
  const { gymId, memberId, gymMembershipId, actor, templateId, name, description, startDate, validTo } = args;
  const activePlans = await lockActivePlansTx(tx, gymId, memberId);
  const status = args.draftIfActive && !args.confirmReplace && activePlans.length > 0 ? 'draft' : 'active';
  const supersededIds = status === 'draft'
    ? []
    : await supersedeActivePlansTx(tx, gymId, memberId, actor, startDate, args.confirmReplace === true);
  let planId: number;
  let planName: string;
  let planDescription: string | null;

  if (templateId) {
    const { rows: tplRows } = await tx.query(
      "SELECT * FROM training_plan_templates WHERE id = ? AND (gym_id IS NULL OR gym_id = ?) AND status = 'active'",
      [templateId, gymId],
    );
    if (tplRows.length === 0) {
      throw Object.assign(new Error('Template not found or not active'), { status: 400 });
    }
    const template = tplRows[0];
    planName = name?.trim() || template.name;
    planDescription = description ?? template.description;

    const { insertId: newPlanId } = await tx.query(
      `INSERT INTO training_plans
        (gym_id, member_id, template_id, name, description, member_notes, status, start_date, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, memberId, templateId, planName, planDescription, template.member_notes ?? null, status, startDate, actor],
    );
    planId = newPlanId;
    // #4011 stage 3: the plan takes every language of the template's name,
    // description and Member Notes — except a field the request gave a text of
    // its own, whose base value no longer matches the template's translations.
    await copyTrainingPlanTranslationsFromTemplate(tx, templateId, planId, {
      names: planName === template.name,
      descriptions: (planDescription ?? null) === (template.description ?? null),
    });

    const { rows: junctionRows } = await tx.query(
      `SELECT j.*, wt.name AS workout_template_name, wt.description AS workout_template_description
       FROM training_plan_template_workouts j JOIN workout_templates wt ON wt.id = j.workout_template_id
       WHERE j.training_plan_template_id = ? ORDER BY j.position ASC`,
      [templateId],
    );
    for (const junction of junctionRows) {
      const { insertId: workoutId } = await tx.query(
        'INSERT INTO workouts (gym_id, training_plan_id, name, description, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [gymId, planId, junction.workout_template_name, junction.workout_template_description, junction.position, junction.scheduled_weekday, junction.numbered_day],
      );
      // #3604 stage 4: the Workout takes the template's name and description translations.
      await copyWorkoutTranslationsFromTemplate(tx, junction.workout_template_id, workoutId);
      const { rows: blockRows } = await tx.query(
        'SELECT * FROM workout_template_blocks WHERE workout_template_id = ? AND deleted_at IS NULL ORDER BY position ASC',
        [junction.workout_template_id],
      );
      for (const block of blockRows) {
        const { insertId: blockId } = await tx.query(
          `INSERT INTO workout_blocks
            (gym_id, workout_id, position, name, description, type,
             rounds, duration_seconds, work_seconds, rest_seconds, is_optional, notes, result_unit, modified_by_membership_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, workoutId, block.position, block.name, block.description, block.type,
           block.rounds, block.duration_seconds, block.work_seconds, block.rest_seconds, block.is_optional, block.notes, block.result_unit ?? null,
           gymMembershipId],
        );
        const { rows: exRows } = await tx.query(
          'SELECT * FROM workout_template_exercises WHERE workout_template_block_id = ? AND deleted_at IS NULL ORDER BY position ASC',
          [block.id],
        );
        for (const ex of exRows) {
          await tx.query(
            `INSERT INTO workout_exercises
              (gym_id, workout_block_id, exercise_id, base_exercise_id, position, min_reps, max_reps, sets, rest_seconds, tempo,
               result_type_id, target_value, min_value, max_value, unit, modified_by_membership_id)
             VALUES (?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [gymId, blockId, ex.exercise_id ?? null, ex.base_exercise_id ?? null, ex.position, ex.min_reps, ex.max_reps, ex.sets, ex.rest_seconds, ex.tempo,
             ex.result_type_id ?? null, ex.target_value ?? null, ex.min_value ?? null, ex.max_value ?? null, ex.unit ?? null,
             gymMembershipId],
          );
        }
      }
    }
  } else {
    planName = (name ?? '').trim();
    planDescription = description ?? null;
    const { insertId: newPlanId } = await tx.query(
      `INSERT INTO training_plans
        (gym_id, member_id, template_id, name, description, status, start_date, created_by)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      [gymId, memberId, planName, planDescription, status, startDate, actor],
    );
    planId = newPlanId;
  }

  if (status === 'draft') return { planId, mtpId: null, planName, status, activePlans, supersededIds };

  const { insertId: mtpId } = await tx.query(
    `INSERT INTO member_training_plans
      (gym_id, member_id, training_plan_id, template_id, name, description, status, start_date, end_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [gymId, memberId, planId, templateId ?? null, planName, planDescription, startDate, validTo ?? null, actor],
  );

  await tx.query('UPDATE members SET member_training_plan_id = ? WHERE id = ? AND gym_id = ?', [mtpId, memberId, gymId]);

  return { planId, mtpId, planName, status, activePlans, supersededIds };
}
