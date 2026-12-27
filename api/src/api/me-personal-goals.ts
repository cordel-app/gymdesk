import { Router } from 'express';
import { assignedGoalDisplayNameSql, assignedGoalLocale } from '../domain/assignedGoalName';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { handleDupEntry } from '../infra/db-helpers';
import { GOAL_LIBRARY_FEATURE_KEYS, assignedGoalIdSql, gymFacingGoalScopeSql, gymGoalStatusSql } from '../domain/goalLibrary';
import { resolveMemberId } from './me';
import { resolveRequestActor } from '../domain/auditActor';
import { readingActor } from '../domain/personalGoalAssignment';
import {
  endDateTransition,
  goalAssignmentFieldError,
  normalizeGoalDate,
  normalizeNotes,
  normalizeTargetUnit,
  normalizeTargetType,
  normalizeTargetValue,
  toDateOnly,
  utcToday,
} from '../domain/personalGoalAssignment';
import {
  defaultStartDate, initialReadingTimestamp, normalizeReadingValue, normalizeRecordedAt, overallGoalProgress,
} from '../domain/goalReadings';
import {
  insertGoalReading, loadGoalReadings, withReadingSummaries, withReadingSummary,
  updateGoalReadingValue,
  deleteGoalReading,
} from './goal-readings';

/**
 * #1036 — **My Goals**: the Personal Goals a member manages for themselves.
 *
 * The model is not this ticket's: `member_personal_goals` (migration 212, #948
 * §4) is the one assignment table, and every rule about what a valid target,
 * date or note is comes from `api/src/domain/personalGoalAssignment.ts`, which
 * the staff router reads too — the two surfaces cannot disagree about what the
 * member is allowed to type, because neither restates it.
 *
 * Four properties are the ticket's rather than this file's:
 *
 * * **The member is never named by the request** (§15, §18). Every route
 *   resolves the caller through `resolveMemberId()` and constrains the row on
 *   `(gym_id, member_id)`, so another member's assignment is a 404 whatever the
 *   URL or the payload says. There is no `member_id` field on any body here.
 * * **A member cannot create a Goal definition** (§4, §6, §16). Nothing in this
 *   router writes `personal_goals`; the selector is a read of the catalogue
 *   under its own gym-facing predicate, and an id outside it is a 404.
 * * **The snapshot is the server's** (§8, #1034 §7). `POST` reads the catalogue
 *   row it has already validated and writes its `name` — and, for a field the
 *   request did not mention, its target — onto the assignment, so a later
 *   rename or re-targeting of the Gym Goal moves nothing the member already
 *   holds. It is the same inheritance `POST /member-personal-goals` applies,
 *   for the same reason.
 * * **Progress is not the member's to set** (§14). `status` is a staff field
 *   (`in_progress` · `achieved` · `abandoned`) and no route here accepts it:
 *   a member ends a goal by removing it, which is what §11 asks for, and
 *   inventing a member-facing progress vocabulary is what §14 rules out.
 *
 * Mounted behind **both** feature flags — `member_web.my_goals` for the section
 * and the catalogue's own `nutrition.personal_goals` — because a gym that hid
 * Personal Goals did not mean "and let members assign them anyway".
 */
export const mePersonalGoalsRouter = Router();

mePersonalGoalsRouter.use(
  requireRole('member'),
  requireFeatureEnabled(GOAL_LIBRARY_FEATURE_KEYS.personal),
  requireFeatureEnabled('member_web.my_goals'),
);

/**
 * What the member is shown for one assignment.
 *
 * `goal_name` is the **snapshot** taken when it was created (migration 218),
 * with the catalogue's current name as the one fallback for a row assigned
 * before that column existed — the staff router's own `COALESCE`, word for
 * word, so the two screens cannot name the same assignment differently.
 *
 * `goal_slug` travels with it because a seeded System goal is shown under its
 * `goals.goal_<slug>` locale key with the stored name as the fallback: the
 * label is the viewer's language, not the row's, so it cannot be resolved here.
 *
 * The actor pair is deliberately **not** projected: who recorded a goal is an
 * administrative fact, and the member's own screen shows the goal.
 *
 * #4380: `goal_display_name` is the goal's stored translation in the member's
 * language (`domain/assignedGoalName.ts`), shown ahead of both.
 */
const columns = () => `
  mpg.id, ${assignedGoalIdSql('mpg')} AS personal_goal_id,
  mpg.target_value, mpg.target_unit, mpg.target_type,
  mpg.start_date, mpg.target_date, mpg.end_date,
  mpg.status, mpg.notes, mpg.created_at, mpg.deleted_at,
  COALESCE(mpg.goal_name, pg.name) AS goal_name,
  ${assignedGoalDisplayNameSql(assignedGoalLocale())},
  pg.slug AS goal_slug, pg.description AS goal_description,
  pg.image_url AS goal_image_url, pg.image_thumbnail_url AS goal_image_thumbnail_url
`;

const FROM = `
  FROM member_personal_goals mpg
  JOIN personal_goal_catalogue pg ON pg.id = ${assignedGoalIdSql('mpg')}
                        AND (pg.gym_id IS NULL OR pg.gym_id = mpg.gym_id)
`;

/** mysql2 hands a DECIMAL back as a string; every number this API reports is a number. */
function shape(row: any) {
  return {
    ...row,
    target_value: row.target_value === null || row.target_value === undefined ? null : Number(row.target_value),
    start_date: toDateOnly(row.start_date),
    target_date: toDateOnly(row.target_date),
    end_date: toDateOnly(row.end_date),
  };
}

/**
 * #1037 §5–§11 — the member sees the same five computed header fields the staff
 * card does (`initial_reading`, `latest_reading`, `progress_percent`, …), from
 * the same summary module, so My Goals and the Member card cannot report one
 * goal's progress two ways.
 */
async function loadOwn(id: unknown, gymId: string, memberId: number) {
  const { rows } = await db.query(
    `SELECT ${columns()} ${FROM} WHERE mpg.id = ? AND mpg.gym_id = ? AND mpg.member_id = ?`,
    [id, gymId, memberId],
  );
  return rows[0] ? withReadingSummary(shape(rows[0]), gymId) : undefined;
}

/* ── The member's goals ───────────────────────────────────────────────────── */

/**
 * §3 and `Q4`'s Past Goals in one read, because they are one list split on one
 * predicate — a second endpoint would be a second place deciding which goals
 * are still being pursued.
 *
 * **Live** is `deleted_at IS NULL AND status = 'in_progress'`, the predicate
 * migration 212's unique key is generated from, so what the page lists as
 * current is exactly what the database refuses a second copy of. Everything
 * else the member has ever held — removed, achieved or abandoned — is a Past
 * Goal, newest first.
 *
 * #4810: `overall_progress` is the mean progress of the live goals, for Home's donut.
 */
mePersonalGoalsRouter.get('/', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json({ goals: [], past_goals: [], overall_progress: null }); }

    const { rows } = await db.query(
      `SELECT ${columns()} ${FROM}
       WHERE mpg.gym_id = ? AND mpg.member_id = ?
       ORDER BY mpg.created_at DESC, mpg.id DESC`,
      [gymId, memberId],
    );
    const all = await withReadingSummaries(rows.map(shape), gymId);
    const live = all.filter((r: any) => r.deleted_at === null && r.status === 'in_progress');
    res.json({
      goals: live,
      past_goals: all.filter((r: any) => !(r.deleted_at === null && r.status === 'in_progress')),
      overall_progress: overallGoalProgress(live),
    });
  } catch (err) { next(err); }
});

/**
 * §5–§7 — the goals the member may still add.
 *
 * The exclusions are the thread's `Q3` answer, "inactive ones and also Q3
 * live": a goal the catalogue has retired (`status = 'deleted'`) and a goal the
 * member already holds live are both left out, and nothing else is. A goal they
 * removed or finished is offered again (§12), which is what makes the selector
 * agree with the server by construction rather than by being stricter than it.
 *
 * Registered **before** `/:id`, or Express reads `available` as an id.
 */
mePersonalGoalsRouter.get('/available', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json({ goals: [] }); }

    // #4088: only this gym's own goals are offered; a System goal reaches a
    // member only as the copy the gym imported.
    const { rows } = await db.query(
      `SELECT pg.id, pg.slug, pg.name, pg.description, pg.target_value, pg.target_unit, pg.target_type
       FROM personal_goal_catalogue pg
       WHERE ${gymFacingGoalScopeSql('personal', 'pg')}
         AND pg.status != 'deleted'
         -- #1181: a goal the gym deactivated is not offered for a new assignment.
         AND ${gymGoalStatusSql('pg')} = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM member_personal_goals mpg
           WHERE ${assignedGoalIdSql('mpg')} = pg.id AND mpg.member_id = ? AND mpg.gym_id = ?
             AND mpg.deleted_at IS NULL AND mpg.status = 'in_progress'
         )
       ORDER BY pg.name ASC, pg.id ASC`,
      [gymId, gymId, memberId, gymId],
    );
    res.json({
      goals: rows.map((row: any) => ({
        ...row,
        target_value: row.target_value === null || row.target_value === undefined ? null : Number(row.target_value),
      })),
    });
  } catch (err) { next(err); }
});

/* ── Assign one to myself ─────────────────────────────────────────────────── */

mePersonalGoalsRouter.post('/', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;

  const goalId = Number(req.body?.personal_goal_id);
  if (!Number.isInteger(goalId) || goalId <= 0) {
    return res.status(400).json({ error: 'personal_goal_id is required' });
  }

  const targetType = normalizeTargetType(req.body?.target_type);
  if ('error' in targetType) return res.status(400).json({ error: targetType.error });
  const targetValue = normalizeTargetValue(req.body?.target_value, { allowNegative: true });
  if ('error' in targetValue) return res.status(400).json({ error: targetValue.error });
  const targetUnit = normalizeTargetUnit(req.body?.target_unit);
  if ('error' in targetUnit) return res.status(400).json({ error: targetUnit.error });
  const startDate = normalizeGoalDate(req.body?.start_date, 'start_date');
  if ('error' in startDate) return res.status(400).json({ error: startDate.error });
  const targetDate = normalizeGoalDate(req.body?.target_date, 'target_date');
  if ('error' in targetDate) return res.status(400).json({ error: targetDate.error });
  const notes = normalizeNotes(req.body?.notes);
  if ('error' in notes) return res.status(400).json({ error: notes.error });

  // #1037 §4 — the member may record where they are starting from as they add
  // the goal. Optional: a goal added before they have measured anything simply
  // reports no readings and `—` for progress until they record one.
  const initialReading = req.body?.initial_reading === undefined || req.body?.initial_reading === null || req.body?.initial_reading === ''
    ? undefined
    : normalizeReadingValue(req.body?.initial_reading);
  if (initialReading && 'error' in initialReading) return res.status(400).json({ error: initialReading.error });
  const initialReadingAt = normalizeRecordedAt(req.body?.initial_reading_at);
  if ('error' in initialReadingAt) return res.status(400).json({ error: initialReadingAt.error });

  const actor = resolveRequestActor(ctx);

  try {
    const memberId = await resolveMemberId(gymId, ctx);

    const { rows: goalRows } = await db.query(
      `SELECT pg.id, pg.name, pg.target_value, pg.target_unit, pg.target_type, ${gymGoalStatusSql('pg')} AS gym_status
       FROM personal_goal_catalogue pg
       WHERE pg.id = ? AND ${gymFacingGoalScopeSql('personal', 'pg')} AND pg.status != 'deleted'`,
      [gymId, goalId, gymId],
    );
    if (goalRows.length === 0) return res.status(404).json({ error: 'Personal goal not found' });
    // #1181 — enforced server-side as on the staff path: a deactivated goal is
    // not assignable, however the picker was reached.
    if (goalRows[0].gym_status !== 'active') {
      return res.status(409).json({ error: 'This Personal Goal is inactive for this gym', code: 'goal_inactive' });
    }

    // #1034 §7 — the snapshot is the server's: a field the request does not
    // mention inherits the Gym Goal as it stands now, an explicit `null` is
    // still a clear, and a submitted value is the per-member override §9 is
    // about. The unit only inherits while the effective value is non-null,
    // because `chk_mpgoal_target_unit` refuses a unit qualifying nothing.
    const catalogue: any = goalRows[0];
    const effectiveValue = targetValue.value === undefined
      ? (catalogue.target_value === null || catalogue.target_value === undefined ? null : Number(catalogue.target_value))
      : targetValue.value;
    const effectiveType = targetType.value ?? (catalogue.target_type === 'relative' ? 'relative' : 'absolute');
    const effectiveUnit = targetUnit.value === undefined
      ? (effectiveValue === null ? null : (catalogue.target_unit ?? null))
      : targetUnit.value;
    // #2133 §3 — no explicit start date: the Initial Reading's day.
    const effectiveStart = defaultStartDate({
      explicit: startDate.value,
      hasInitialReading: !!(initialReading && 'value' in initialReading),
      initialReadingAt: initialReadingAt.value,
    });

    const fieldError = goalAssignmentFieldError({
      targetValue: effectiveValue,
      targetUnit: effectiveUnit,
      targetType: effectiveType,
      startDate: effectiveStart,
      targetDate: targetDate.value ?? null,
    });
    if (fieldError) return res.status(400).json({ error: fieldError });

    // `status` takes the column's own default (`in_progress`) and is not
    // accepted from the member (§14), and `end_date` stays NULL because the
    // assignment is live the moment it is created.
    // The goal and its initial reading commit together, exactly as the staff
    // assign does (#1037 §4).
    const insertId = await db.transaction(async (tx) => {
      const { insertId: assignmentId } = await tx.query(
        `INSERT INTO member_personal_goals
           (gym_id, member_id, personal_goal_id, base_personal_goal_id, goal_name, target_value, target_unit, target_type,
            start_date, target_date, notes, created_by)
         VALUES (?, ?, (SELECT id FROM personal_goals WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_personal_goals WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          gymId, memberId, goalId, goalId, catalogue.name,
          effectiveValue, effectiveUnit, effectiveType,
          effectiveStart, targetDate.value ?? null,
          notes.value ?? null, actor,
        ],
      );
      if (initialReading && 'value' in initialReading) {
        await insertGoalReading(tx, {
          gymId,
          assignmentId,
          value: initialReading.value,
          recordedAt: initialReadingTimestamp({
            explicit: initialReadingAt.value,
            startDate: startDate.value ?? null,
          }),
          isInitial: true,
          actor: readingActor(ctx),
        });
      }
      return assignmentId;
    });

    res.status(201).json(await loadOwn(insertId, gymId, memberId));
  } catch (err) {
    // `mpgoal_live_goal_key` is the §7 rule in the database: one live,
    // in-progress assignment per (member, goal). The selector already hides it,
    // so this is the backend half §7 asks for rather than a duplicate of it.
    handleDupEntry(err, res, next, 'This goal is already in your goals');
  }
});

/* ── Edit my own ──────────────────────────────────────────────────────────── */

/**
 * §9 — the member edits **their** target, never the Gym Goal: this route writes
 * `member_personal_goals` and nothing else, so the catalogue row the assignment
 * was taken from is untouched whatever is submitted.
 *
 * Partial, like the staff `PUT`: a field the body does not mention keeps what
 * it is stored with, and an explicit `null` clears it. `personal_goal_id` is
 * immutable here as it is there — re-pointing an assignment is a remove plus an
 * add, which is also §12's own answer.
 */
mePersonalGoalsRouter.put('/:id', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { id } = req.params;

  const targetType = normalizeTargetType(req.body?.target_type);
  if ('error' in targetType) return res.status(400).json({ error: targetType.error });
  const targetValue = normalizeTargetValue(req.body?.target_value, { allowNegative: true });
  if ('error' in targetValue) return res.status(400).json({ error: targetValue.error });
  const targetUnit = normalizeTargetUnit(req.body?.target_unit);
  if ('error' in targetUnit) return res.status(400).json({ error: targetUnit.error });
  const startDate = normalizeGoalDate(req.body?.start_date, 'start_date');
  if ('error' in startDate) return res.status(400).json({ error: startDate.error });
  const targetDate = normalizeGoalDate(req.body?.target_date, 'target_date');
  if ('error' in targetDate) return res.status(400).json({ error: targetDate.error });
  const notes = normalizeNotes(req.body?.notes);
  if ('error' in notes) return res.status(400).json({ error: notes.error });

  const actor = resolveRequestActor(ctx);

  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const previous = await loadOwn(id, gymId, memberId);
    if (!previous || previous.deleted_at !== null) {
      return res.status(404).json({ error: 'Goal not found' });
    }

    // Checked against the row the write produces, not against the body:
    // clearing `target_value` while a stored `target_unit` stays behind is the
    // case a per-field check misses, and the CHECK would answer it as a driver
    // error the global handler turns into a bare 500 (#966).
    const fieldError = goalAssignmentFieldError({
      targetValue: targetValue.value === undefined ? previous.target_value : targetValue.value,
      // #2133 §2 — type and unit are read-only on edit; clearing the value clears the unit.
      targetUnit: targetValue.value === null ? null : previous.target_unit,
      targetType: previous.target_type,
      startDate: startDate.value === undefined ? previous.start_date : startDate.value,
      targetDate: targetDate.value === undefined ? previous.target_date : targetDate.value,
    });
    if (fieldError) return res.status(400).json({ error: fieldError });

    const updates: string[] = [];
    const params: unknown[] = [actor];
    if (targetValue.value !== undefined) { updates.push('target_value = ?'); params.push(targetValue.value); }
    if (targetValue.value === null && previous.target_unit !== null) updates.push('target_unit = NULL');
    if (startDate.value !== undefined) { updates.push('start_date = ?'); params.push(startDate.value); }
    if (targetDate.value !== undefined) { updates.push('target_date = ?'); params.push(targetDate.value); }
    if (notes.value !== undefined) { updates.push('notes = ?'); params.push(notes.value); }
    params.push(id, gymId, memberId);

    await db.query(
      `UPDATE member_personal_goals SET modified_at = UTC_TIMESTAMP(), modified_by = ?${updates.map((u) => `, ${u}`).join('')}
       WHERE id = ? AND gym_id = ? AND member_id = ?`,
      params,
    );

    res.json(await loadOwn(id, gymId, memberId));
  } catch (err) { next(err); }
});

/* ── My readings ──────────────────────────────────────────────────────────────
 * #1037 §35 — the member's half of the reading history. Every route resolves
 * the caller through `resolveMemberId()` and constrains the assignment on
 * `(gym_id, member_id)`, so another member's goal is a 404 whatever id the URL
 * carries and no body names a member.
 *
 * They are the same two writers the staff router has, over the same helpers: a
 * measurement, and a new baseline (§21). There is no edit and no delete (§34),
 * and the member sets no progress status here either — that is still staff's
 * (#1036 §14). */

async function requireOwn(id: unknown, gymId: string, memberId: number, res: any) {
  const assignment = await loadOwn(id, gymId, memberId);
  if (!assignment || assignment.deleted_at !== null) {
    res.status(404).json({ error: 'Goal not found' });
    return undefined;
  }
  return assignment;
}

mePersonalGoalsRouter.get('/:id/readings', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const assignment = await requireOwn(req.params.id, gymId, memberId, res);
    if (!assignment) return;
    res.json(await loadGoalReadings(assignment.id, gymId, assignment.target_value, { includeActor: false, targetType: assignment.target_type }));
  } catch (err) { next(err); }
});

mePersonalGoalsRouter.post('/:id/readings', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const value = normalizeReadingValue(req.body?.value);
  if ('error' in value) return res.status(400).json({ error: value.error });
  const recordedAt = normalizeRecordedAt(req.body?.recorded_at);
  if ('error' in recordedAt) return res.status(400).json({ error: recordedAt.error });

  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const assignment = await requireOwn(req.params.id, gymId, memberId, res);
    if (!assignment) return;

    await insertGoalReading(db, {
      gymId,
      assignmentId: assignment.id,
      value: value.value,
      recordedAt: recordedAt.value,
      isInitial: false,
      actor: readingActor(ctx),
    });
    res.status(201).json(await loadGoalReadings(assignment.id, gymId, assignment.target_value, { includeActor: false, targetType: assignment.target_type }));
  } catch (err) { next(err); }
});

/** §21 — the member's own re-baseline: an added period boundary, nothing overwritten. */
mePersonalGoalsRouter.post('/:id/initial-reading', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const value = normalizeReadingValue(req.body?.value);
  if ('error' in value) return res.status(400).json({ error: value.error });
  const recordedAt = normalizeRecordedAt(req.body?.recorded_at);
  if ('error' in recordedAt) return res.status(400).json({ error: recordedAt.error });

  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const assignment = await requireOwn(req.params.id, gymId, memberId, res);
    if (!assignment) return;

    await insertGoalReading(db, {
      gymId,
      assignmentId: assignment.id,
      value: value.value,
      recordedAt: recordedAt.value,
      isInitial: true,
      actor: readingActor(ctx),
    });
    res.status(201).json(await loadGoalReadings(assignment.id, gymId, assignment.target_value, { includeActor: false, targetType: assignment.target_type }));
  } catch (err) { next(err); }
});

/** #2181 — the member's own reading edit (value only) and hard delete. */
mePersonalGoalsRouter.put('/:id/readings/:readingId', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const value = normalizeReadingValue(req.body?.value);
  if ('error' in value) return res.status(400).json({ error: value.error });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const assignment = await requireOwn(req.params.id, gymId, memberId, res);
    if (!assignment) return;
    const ok = await updateGoalReadingValue(assignment.id, Number(req.params.readingId), gymId, value.value);
    if (!ok) return res.status(404).json({ error: 'Reading not found' });
    res.json(await loadGoalReadings(assignment.id, gymId, assignment.target_value, { includeActor: false, targetType: assignment.target_type }));
  } catch (err) { next(err); }
});

mePersonalGoalsRouter.delete('/:id/readings/:readingId', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const assignment = await requireOwn(req.params.id, gymId, memberId, res);
    if (!assignment) return;
    const removed = await deleteGoalReading(assignment.id, Number(req.params.readingId), gymId);
    if (!removed) return res.status(404).json({ error: 'Reading not found' });
    res.json(await loadGoalReadings(assignment.id, gymId, assignment.target_value, { includeActor: false, targetType: assignment.target_type }));
  } catch (err) { next(err); }
});

/* ── Remove my own ────────────────────────────────────────────────────────── */

/**
 * §11/§12 — removing an assignment, which is a soft delete and nothing else:
 * the Gym Goal it names is never touched, so it stays in the catalogue and
 * comes back in the selector, and assigning it again creates a **new** row with
 * its own snapshot rather than resurrecting this one (the thread's `Q4`: "a
 * brand new one will be created").
 *
 * The progress `status` is deliberately left where it was (migration 212): a
 * goal removed after being achieved still records that it was achieved. What
 * the removal adds is `end_date`, through the one helper that decides it.
 */
mePersonalGoalsRouter.delete('/:id', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { id } = req.params;
  const actor = resolveRequestActor(ctx);

  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const previous = await loadOwn(id, gymId, memberId);
    if (!previous) return res.status(404).json({ error: 'Goal not found' });
    if (previous.deleted_at !== null) return res.status(409).json({ error: 'Goal is already removed' });

    const endDate = endDateTransition({
      nextLive: false,
      storedEndDate: toDateOnly(previous.end_date),
      today: utcToday(),
    });

    const updates: string[] = [];
    const params: unknown[] = [actor];
    if (endDate !== undefined) { updates.push('end_date = ?'); params.push(endDate); }
    params.push(id, gymId, memberId);

    await db.query(
      `UPDATE member_personal_goals SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, modified_at = UTC_TIMESTAMP()${updates.map((u) => `, ${u}`).join('')}
       WHERE id = ? AND gym_id = ? AND member_id = ?`,
      params,
    );
    res.status(204).send();
  } catch (err) { next(err); }
});
