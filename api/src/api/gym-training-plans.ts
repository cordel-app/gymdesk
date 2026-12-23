import { Router } from 'express';
import { parseStatusListFilter, statusListSql } from '../domain/listStatusFilter';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { createTrainingPlanTx, trainingPlanErrorBody } from './training-plan-creation';
import { assertStartsToday, gymLocalToday } from './training-plan-activation';
import { planTreeSelect } from './training-plans';
import { BASE_LOCALE, SUPPORTED_LOCALES, TRANSLATABLE_LOCALES, getRequestLocale } from '../infra/locale';
import { trainingPlanTextColumns } from '../domain/trainingPlanTranslations';

/**
 * #67: gym-level Training Plans module — the cross-member listing behind the
 * new sidebar page, plus the creation endpoint used by all three workflows
 * (from template, from scratch, assign-from-template shortcut). Mutations on
 * a plan's contents stay on the member-scoped router (training-plans.ts);
 * every listing row carries member_id so the client can reach those routes.
 *
 * Creation enforces the existing-active-plans rule server-side: if the member
 * already has Active plans and the client didn't say what to do, respond 409
 * so the UI can prompt keep-vs-expire; 'expire' closes those plans
 * (status = expired, end_date = the new plan's start date) and their
 * assignment-history rows in the same transaction that creates the new plan.
 */

export const gymTrainingPlansRouter = Router();

// Every status the list can show: a plan's (a Draft has no assignment yet) and an assignment's.
const LIST_STATUSES = ['draft', 'active', 'expired', 'completed', 'cancelled'];

/**
 * #4725: the list shows, searches, filters and sorts by the assignment row's own name and
 * status. A plan is one row, so it is read with its latest assignment. Only a plan that was
 * never assigned (a Draft: activation writes the assignment) is listed by its own values;
 * an assignment whose name is null keeps it null.
 */
const LATEST_ASSIGNMENT_JOIN = `
      LEFT JOIN member_training_plans mtp ON mtp.id = (
        SELECT MAX(x.id) FROM member_training_plans x WHERE x.training_plan_id = tp.id AND x.gym_id = tp.gym_id)`;
const LISTED_NAME = 'IF(mtp.id IS NULL, tp.name, mtp.name)';
const LISTED_STATUS = 'IF(mtp.id IS NULL, tp.status, mtp.status)';

const SORT_COLUMNS: Record<string, string> = {
  name: LISTED_NAME,
  member: 'm.name',
  template: 'tpt.name',
  status: LISTED_STATUS,
  start_date: 'tp.start_date',
  end_date: 'tp.end_date',
  created_by: 'tp.created_by',
  created_at: 'tp.created_at',
  modified_at: 'tp.modified_at',
};
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

gymTrainingPlansRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  // #3868: one status or a combination (`active,draft`, the Admin's default).
  const statusFilter = parseStatusListFilter(req.query.status, LIST_STATUSES);
  if ('error' in statusFilter) return res.status(400).json({ error: statusFilter.error });
  const statuses = statusFilter.statuses;
  const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  const toId = (v: any) => (v == null || v === '' ? null : Number(v));
  const memberId = toId(req.query.member_id);
  if (memberId !== null && !Number.isInteger(memberId)) return res.status(400).json({ error: 'member_id must be a member id' });
  // #1182: created_by is the plain-text actor snapshot, so the filter is its exact text.
  const createdBy = typeof req.query.created_by === 'string' && req.query.created_by !== '' ? req.query.created_by : null;
  // template_id: numeric id, or the literal 'custom' for plans created from scratch
  const templateRaw = req.query.template_id;
  let templateId: number | 'custom' | null = null;
  if (templateRaw != null && templateRaw !== '') {
    if (templateRaw === 'custom') templateId = 'custom';
    else if (Number.isInteger(Number(templateRaw))) templateId = Number(templateRaw);
    else return res.status(400).json({ error: "template_id must be a template id or 'custom'" });
  }
  const dateFilter = (key: string): string | null => {
    const v = req.query[key];
    if (v == null || v === '') return null;
    if (typeof v !== 'string' || !DATE_RE.test(v)) throw Object.assign(new Error(`${key} must be YYYY-MM-DD`), { status: 400 });
    return v;
  };
  const sortKey = typeof req.query.sort === 'string' && req.query.sort in SORT_COLUMNS ? req.query.sort : 'created_at';
  const dir = req.query.dir === 'asc' ? 'ASC' : 'DESC';
  // limit/offset are validated integers — interpolated because mysql2 prepared
  // statements don't accept placeholders in LIMIT reliably.
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? DEFAULT_LIMIT), 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
  try {
    const where: string[] = ['tp.gym_id = ?', "tp.status != 'deleted'"];
    const params: any[] = [gymId];
    if (statuses) { where.push(statusListSql(LISTED_STATUS, statuses)); params.push(...statuses); }
    if (name) { where.push(`${LISTED_NAME} LIKE ?`); params.push(`%${name}%`); }
    if (memberId !== null) { where.push('tp.member_id = ?'); params.push(memberId); }
    if (createdBy !== null) { where.push('tp.created_by = ?'); params.push(createdBy); }
    if (templateId === 'custom') where.push('tp.template_id IS NULL');
    else if (templateId !== null) { where.push('tp.template_id = ?'); params.push(templateId); }
    const createdFrom = dateFilter('created_from');
    const createdTo = dateFilter('created_to');
    const modifiedFrom = dateFilter('modified_from');
    const modifiedTo = dateFilter('modified_to');
    if (createdFrom) { where.push('tp.created_at >= ?'); params.push(createdFrom); }
    if (createdTo) { where.push('tp.created_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(createdTo); }
    if (modifiedFrom) { where.push('tp.modified_at >= ?'); params.push(modifiedFrom); }
    if (modifiedTo) { where.push('tp.modified_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(modifiedTo); }
    const whereSql = where.join(' AND ');

    const fromSql = `
      FROM training_plans tp
      JOIN members m ON m.id = tp.member_id
      LEFT JOIN training_plan_templates tpt ON tpt.id = tp.template_id${LATEST_ASSIGNMENT_JOIN}`;

    const { rows: countRows } = await db.query(`SELECT COUNT(*) AS total ${fromSql} WHERE ${whereSql}`, params);
    const { rows } = await db.query(
      `SELECT tp.id, tp.name, tp.description, tp.member_notes, tp.status, tp.start_date, tp.end_date,
              ${trainingPlanTextColumns('tp', getRequestLocale(req))},
              mtp.id AS member_training_plan_id, mtp.name AS member_training_plan_name, mtp.status AS member_training_plan_status,
              tp.member_id, m.name AS member_name, tp.draft_of_plan_id,
              tp.template_id, tpt.name AS template_name,
              tp.created_by, tp.created_at, tp.modified_at, tp.modified_by,
              (SELECT COUNT(*) FROM workouts w WHERE w.training_plan_id = tp.id AND w.deleted_at IS NULL) AS day_count
       ${fromSql}
       WHERE ${whereSql}
       ORDER BY ${SORT_COLUMNS[sortKey]} ${dir} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    res.json({ items: rows, total: Number(countRows[0].total), limit, offset });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// Distinct assigners of this gym's non-deleted plans — populates the Created By filter.
gymTrainingPlansRouter.get('/created-by-options', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT tp.created_by AS name
       FROM training_plans tp
       WHERE tp.gym_id = ? AND tp.status != 'deleted' AND tp.created_by IS NOT NULL
       ORDER BY tp.created_by ASC`,
      [gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// Full plan tree plus the display names the editor header needs. Content
// mutations then go through /members/:memberId/training-plans/:planId/…
/**
 * #4011 stage 3: the languages an Assigned Training Plan's texts are entered in,
 * for the Admin's globe fields. Registered before `/:id`.
 */
gymTrainingPlansRouter.get('/locales', (_req, res) => {
  res.json({ locales: SUPPORTED_LOCALES, base_locale: BASE_LOCALE, translatable: TRANSLATABLE_LOCALES });
});

gymTrainingPlansRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { id } = req.params as { id: string };
  try {
    const { rows } = await db.query(
      `${planTreeSelect(getRequestLocale(req))} WHERE tp.id = ? AND tp.gym_id = ? AND tp.status != 'deleted'`,
      [id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Training plan not found' });
    const plan = rows[0];
    const { rows: nameRows } = await db.query(
      `SELECT m.name AS member_name, tpt.name AS template_name
       FROM training_plans tp
       JOIN members m ON m.id = tp.member_id
       LEFT JOIN training_plan_templates tpt ON tpt.id = tp.template_id
       WHERE tp.id = ?`,
      [id],
    );
    res.json({ ...plan, ...nameRows[0] });
  } catch (err) {
    next(err);
  }
});

gymTrainingPlansRouter.post('/', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { member_id, template_id, name, description, start_date, on_existing_active, confirm, draft_if_active } = req.body;

  const memberId = Number(member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  const templateId = template_id == null || template_id === '' ? null : Number(template_id);
  if (templateId !== null && (!Number.isInteger(templateId) || templateId <= 0)) {
    return res.status(400).json({ error: 'template_id must be a template id' });
  }
  if (!templateId && !name?.trim()) {
    return res.status(400).json({ error: 'name is required when creating a plan from scratch (no template_id)' });
  }
  if (on_existing_active != null && !['keep', 'expire'].includes(on_existing_active)) {
    return res.status(400).json({ error: "on_existing_active must be 'keep' or 'expire'" });
  }

  try {
    const { rows: memberRows } = await db.query(
      'SELECT 1 FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [memberId, gymId],
    );
    if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

    const today = await gymLocalToday(gymId);
    assertStartsToday(start_date, today);
    const result = await db.transaction(async (tx) => {
      const created = await createTrainingPlanTx(tx, {
        gymId, memberId, gymMembershipId, actor,
        templateId,
        name: name?.trim() || null,
        description,
        startDate: today,
        validTo: null,
        confirmReplace: confirm === true || on_existing_active === 'expire',
        // #4723: the New Training Plan dialog keeps an unaccepted plan as a Draft.
        draftIfActive: draft_if_active === true,
      });
      return { ...created, expiredIds: created.supersededIds };
    });

    for (const expiredId of result.expiredIds) {
      recordAudit(req, {
        action: 'status_change', entityType: 'training_plan', entityId: expiredId,
        previous: { status: 'active' }, next: { status: 'completed', replaced_by: result.planId },
      });
    }
    const { rows } = await db.query(
      `SELECT tp.*, ${trainingPlanTextColumns('tp', getRequestLocale(req))}, m.name AS member_name, tpt.name AS template_name
       FROM training_plans tp
       JOIN members m ON m.id = tp.member_id
       LEFT JOIN training_plan_templates tpt ON tpt.id = tp.template_id
       WHERE tp.id = ?`,
      [result.planId],
    );
    recordAudit(req, {
      action: 'create', entityType: 'training_plan', entityId: result.planId,
      next: { member_id: memberId, template_id: templateId, name: result.planName, status: result.status, start_date: today },
    });
    // A Draft answers with the active plan its activation would complete, for the confirmation.
    res.status(201).json(result.status === 'draft'
      ? { ...rows[0], current_plan: result.activePlans[0], active_count: result.activePlans.length }
      : rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(trainingPlanErrorBody(err));
    next(err);
  }
});
