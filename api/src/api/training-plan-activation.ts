import { db, Tx } from '../infra/db';
import { gymToday } from '../domain/workoutProgress';
import { baseTrainingPlanName, previousDay, versionedTrainingPlanName } from '../domain/trainingPlanVersioning';
import { activePlanExistsError, lockActivePlansTx, supersedeActivePlansTx } from './training-plan-creation';
import { sameAssignedPlanContent } from '../domain/assignedPlanContent';
import { loadTrainingPlanContent } from './assigned-plan-content';
import { replaceTrainingPlanTranslationsFrom } from '../domain/trainingPlanTranslations';

/**
 * #3477: the one way a Draft Assigned Training Plan becomes Active. Both kinds of Draft go
 * through it:
 *
 * - a **version draft** (`draft_of_plan_id`, #1969): its source must still be active; the
 *   source is completed yesterday and renamed with its date range, the draft starts today
 *   with the `[today - Open End]` suffix (the rule `POST /publish-version` always had);
 * - a **plain draft** (Duplicate, #112; New Training Plan not accepted, #4723): every active
 *   plan of the member is completed through #2573's `supersedeActivePlansTx()` (ends
 *   yesterday, never before its own start, history kept) and the draft starts today.
 *
 * - a **draft of a Completed plan** (#3547, `draft_of_plan_id` naming a `completed` plan):
 *   the Completed plan is history and is never touched; the draft is activated as a plain
 *   draft (it replaces the member's active plan) and loses its `draft_of_plan_id`.
 *
 * An activation that would complete an active plan needs `confirm` (#4723): without it the
 * transaction refuses with `409 active_plan_exists` and nothing changes.
 *
 * Either way it runs under the member-row lock, writes the `member_training_plans` row and
 * re-points `members.member_training_plan_id`, so no two plans are left active.
 */

export type ActivationResult = {
  previousIds: number[];
  previousName: string | null;
  startDate: string;
  /**
   * #3870: set when a version Draft changed only the plan's metadata. The source plan took the
   * Draft's name and description in place (its own date suffix kept), the Draft was discarded
   * (soft-deleted) and no version was created: this is the id of the plan that stays active.
   */
  updatedInPlaceId?: number;
};

function isoDay(value: string | Date | null | undefined): string | null {
  if (value == null || value === '') return null;
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

export async function gymLocalToday(gymId: string): Promise<string> {
  const { rows } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  return gymToday(new Date(), rows[0]?.time_zone ?? 'Europe/Madrid');
}

/**
 * #4723: an assigned plan is only ever activated from the gym's today. The clients send no start
 * date; one that names another day is refused rather than ignored.
 */
export function assertStartsToday(startDate: unknown, today: string): void {
  if (startDate == null || startDate === '') return;
  if (startDate !== today) fail(400, 'A training plan starts today, in the time zone of the gym', 'start_date_not_today');
}

function fail(status: number, message: string, code?: string): never {
  throw Object.assign(new Error(message), { status, code });
}

export async function activateDraftTrainingPlanTx(
  tx: Tx, args: { gymId: string; memberId: string; planId: string; actor: string | null; today: string; confirm: boolean; versionOnly?: boolean },
): Promise<ActivationResult> {
  const { gymId, memberId, planId, actor, today } = args;
  const activePlans = await lockActivePlansTx(tx, gymId, memberId);
  const { rows: draftRows } = await tx.query(
    `SELECT id, name, description, member_notes, status, draft_of_plan_id, template_id, start_date, end_date
     FROM training_plans WHERE id = ? AND member_id = ? AND gym_id = ? FOR UPDATE`,
    [planId, memberId, gymId],
  );
  const draft = draftRows[0];
  if (!draft || draft.status === 'deleted') fail(404, 'Training plan not found');
  if (args.versionOnly && (draft.status !== 'draft' || !draft.draft_of_plan_id)) {
    fail(409, 'Only a draft created by editing a plan can be published');
  }
  if (draft.status !== 'draft') fail(409, 'Only a Draft training plan can be activated', 'not_draft');

  let orig: any = null;
  if (draft.draft_of_plan_id) {
    const { rows: origRows } = await tx.query(
      'SELECT id, name, status, start_date FROM training_plans WHERE id = ? AND member_id = ? AND gym_id = ? FOR UPDATE',
      [draft.draft_of_plan_id, memberId, gymId],
    );
    orig = origRows[0];
  }
  if (draft.draft_of_plan_id && orig?.status !== 'completed') {
    const yesterday = previousDay(today);
    if (!orig || orig.status !== 'active') fail(409, 'The plan this draft was created from is no longer active');
    const origStart = isoDay(orig.start_date) as string;
    // #3870: a version Draft whose content is its source's changed only metadata — no new version.
    if (sameAssignedPlanContent(await loadTrainingPlanContent(tx, draft.id), await loadTrainingPlanContent(tx, orig.id))) {
      const sourceName = baseTrainingPlanName(orig.name) !== orig.name && origStart
        ? versionedTrainingPlanName(draft.name, origStart, null)
        : baseTrainingPlanName(draft.name);
      await tx.query(
        `UPDATE training_plans SET name = ?, description = ?, member_notes = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ? AND gym_id = ?`,
        [sourceName, draft.description ?? null, draft.member_notes ?? null, actor, orig.id, gymId],
      );
      // #4011 stage 3: the Draft's texts in every language replace the plan's.
      await replaceTrainingPlanTranslationsFrom(tx, draft.id, orig.id);
      await tx.query(
        "UPDATE member_training_plans SET name = ?, description = ? WHERE training_plan_id = ? AND gym_id = ? AND status = 'active'",
        [sourceName, draft.description ?? null, orig.id, gymId],
      );
      await tx.query(
        "UPDATE training_plans SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?",
        [actor, draft.id, gymId],
      );
      return { previousIds: [], previousName: null, startDate: origStart, updatedInPlaceId: Number(orig.id) };
    }
    const others = activePlans.filter((p) => Number(p.id) !== Number(orig.id));
    if (!args.confirm) throw activePlanExistsError([{ id: orig.id, name: orig.name }, ...others]);
    const previousName = versionedTrainingPlanName(orig.name, origStart, yesterday);
    await tx.query(
      `UPDATE training_plans SET status = 'completed', end_date = ?, name = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ?`,
      [yesterday, previousName, actor, orig.id, gymId],
    );
    await tx.query(
      "UPDATE member_training_plans SET status = 'completed', end_date = ? WHERE training_plan_id = ? AND gym_id = ? AND status = 'active'",
      [yesterday, orig.id, gymId],
    );
    // #4723: any other active plan the member still held is completed too, so one stays active.
    const otherIds = await supersedeActivePlansTx(tx, gymId, memberId, actor, today, true);
    const newName = versionedTrainingPlanName(draft.name, today, null);
    await tx.query(
      `UPDATE training_plans SET status = 'active', start_date = ?, end_date = NULL, draft_of_plan_id = NULL, name = ?,
              modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ?`,
      [today, newName, actor, draft.id, gymId],
    );
    await insertAssignmentTx(tx, gymId, memberId, draft.id, draft.template_id, newName, draft.description, today, null, actor);
    return { previousIds: [orig.id, ...otherIds], previousName, startDate: today };
  }

  const startDate = today;
  const endDate = isoDay(draft.end_date);
  if (endDate && endDate < startDate) fail(400, 'End Date cannot be before the start date the plan is activated on', 'end_before_start');

  const previousIds = await supersedeActivePlansTx(tx, gymId, memberId, actor, startDate, args.confirm);
  await tx.query(
    `UPDATE training_plans SET status = 'active', start_date = ?, draft_of_plan_id = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE id = ? AND gym_id = ?`,
    [startDate, actor, draft.id, gymId],
  );
  await insertAssignmentTx(tx, gymId, memberId, draft.id, draft.template_id, draft.name, draft.description, startDate, endDate, actor);
  return { previousIds, previousName: activePlans[0]?.name ?? null, startDate };
}

async function insertAssignmentTx(
  tx: Tx, gymId: string, memberId: string, planId: number, templateId: number | null, name: string,
  description: string | null, validFrom: string, validTo: string | null, actor: string | null,
): Promise<void> {
  const { insertId: mtpId } = await tx.query(
    `INSERT INTO member_training_plans
      (gym_id, member_id, training_plan_id, template_id, name, description, status, start_date, end_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [gymId, memberId, planId, templateId ?? null, name, description, validFrom, validTo, actor],
  );
  await tx.query('UPDATE members SET member_training_plan_id = ? WHERE id = ? AND gym_id = ?', [mtpId, memberId, gymId]);
}

/**
 * #3477: what activating a Draft would do, for the confirmation: the plan it completes (a version
 * draft's source, else the member's active plan) and the day it would start (always the gym's today, #4723). Reads only.
 */
export async function loadActivationPreview(
  gymId: string, memberId: string, planId: string, today: string,
): Promise<{ current_plan: { id: number; name: string } | null; active_count: number; start_date: string; version_draft: boolean } | null> {
  const { rows } = await db.query(
    "SELECT id, status, draft_of_plan_id FROM training_plans WHERE id = ? AND member_id = ? AND gym_id = ? AND status != 'deleted'",
    [planId, memberId, gymId],
  );
  const plan = rows[0];
  if (!plan) return null;
  if (plan.status !== 'draft') fail(409, 'Only a Draft training plan can be activated', 'not_draft');
  // #3547: a draft of a Completed plan is previewed as a plain draft (it replaces the active plan).
  const { rows: src } = plan.draft_of_plan_id
    ? await db.query('SELECT status FROM training_plans WHERE id = ? AND gym_id = ?', [plan.draft_of_plan_id, gymId])
    : { rows: [] as any[] };
  const versionDraft = !!plan.draft_of_plan_id && src[0]?.status !== 'completed';
  const { rows: active } = await db.query(
    "SELECT id, name FROM training_plans WHERE member_id = ? AND gym_id = ? AND status = 'active' ORDER BY created_at DESC, id DESC",
    [memberId, gymId],
  );
  // The plan it names: a version draft's own source, else the member's latest active plan.
  const current = versionDraft ? active.find((p: any) => Number(p.id) === Number(plan.draft_of_plan_id)) : active[0];
  return {
    current_plan: current ? { id: current.id, name: current.name } : null,
    active_count: active.length, start_date: today, version_draft: versionDraft,
  };
}
