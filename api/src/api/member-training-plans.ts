import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { createTrainingPlanTx } from './training-plan-creation';

/**
 * #55: MemberTrainingPlan — assignment history (never overwritten) + the
 * clone-on-assign transaction. Mounted at /members/:memberId/member-training-plans
 * (mergeParams: true).
 *
 * A trainer either clones a TrainingPlanTemplate fresh for this member
 * (template_id given) or creates a blank ad-hoc TrainingPlan (template_id
 * omitted) to be built out afterward via training-plans.ts. Per ticket
 * clarification a member can have several active plans at once, so there is
 * no conflict/409 handling here on assign. start_date/end_date (valid_from/
 * valid_to until #3827) are system-managed on status transitions.
 */

export const memberTrainingPlansRouter = Router({ mergeParams: true });

const MTP_STATUSES = ['active', 'completed', 'cancelled'];

async function memberExists(memberId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query('SELECT 1 FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId]);
  return rows.length > 0;
}

memberTrainingPlansRouter.get('/', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId } = req.params as { memberId: string };
  try {
    // #1965: the plan's own status (the one Assigned Training Plans shows) outranks the
    // assignment row's, which Complete / expiry on the plan never updated. The raw value
    // stays available as assignment_status.
    const { rows } = await db.query(
      `SELECT mtp.*, mtp.status AS assignment_status,
              CASE WHEN tp.status IN ('draft', 'completed', 'expired') THEN tp.status ELSE mtp.status END AS status,
              tp.name AS training_plan_name, tp.status AS training_plan_status
       FROM member_training_plans mtp JOIN training_plans tp ON tp.id = mtp.training_plan_id
       WHERE mtp.member_id = ? AND mtp.gym_id = ? ORDER BY mtp.created_at DESC`,
      [memberId, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

memberTrainingPlansRouter.post('/', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { memberId } = req.params as { memberId: string };
  const { template_id, name, description, confirm } = req.body;
  // #3827: the column is end_date; `valid_to` is still read from an older client.
  const endDate = req.body.end_date ?? req.body.valid_to ?? null;

  if (!(await memberExists(memberId, gymId))) return res.status(404).json({ error: 'Member not found' });

  if (!template_id && !name?.trim()) {
    return res.status(400).json({ error: 'name is required when creating a plan from scratch (no template_id)' });
  }

  try {
    const result = await db.transaction(async (tx) =>
      createTrainingPlanTx(tx, {
        gymId, memberId, gymMembershipId, actor,
        templateId: template_id ?? null,
        name: name?.trim() || null,
        description,
        startDate: null,
        validTo: endDate,
        confirmReplace: confirm === true,
      }),
    );

    const { rows } = await db.query(
      `SELECT mtp.*, tp.name AS training_plan_name FROM member_training_plans mtp
       JOIN training_plans tp ON tp.id = mtp.training_plan_id WHERE mtp.id = ?`,
      [result.mtpId],
    );
    recordAudit(req, {
      action: 'assign', entityType: 'member_training_plan', entityId: result.mtpId,
      next: { member_id: memberId, training_plan_id: result.planId, template_id: template_id ?? null },
    });
    for (const id of result.supersededIds) {
      recordAudit(req, { action: 'status_change', entityType: 'training_plan', entityId: id,
        previous: { status: 'active' }, next: { status: 'completed', replaced_by: result.planId } });
    }
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json(err.code ? { error: err.message, code: err.code, current_plan: err.current_plan } : { error: err.message });
    next(err);
  }
});

memberTrainingPlansRouter.patch('/:id', requireModuleWrite('TRAINING'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId, id } = req.params as { memberId: string; id: string };
  const { status } = req.body;
  if (!status || !MTP_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${MTP_STATUSES.join(', ')}` });
  }
  try {
    const { rows: currentRows } = await db.query(
      'SELECT * FROM member_training_plans WHERE id = ? AND member_id = ? AND gym_id = ?',
      [id, memberId, gymId],
    );
    if (currentRows.length === 0) return res.status(404).json({ error: 'Assignment not found' });
    const current = currentRows[0];

    const becomingActive = status === 'active' && current.status !== 'active';
    const leavingActive = status !== 'active' && current.status === 'active';

    await db.query(
      `UPDATE member_training_plans SET
        status = ?,
        start_date = ${becomingActive ? 'CURRENT_DATE()' : 'start_date'},
        end_date = ${leavingActive ? 'CURRENT_DATE()' : 'end_date'}
       WHERE id = ? AND member_id = ? AND gym_id = ?`,
      [status, id, memberId, gymId],
    );
    const { rows } = await db.query('SELECT * FROM member_training_plans WHERE id = ?', [id]);
    recordAudit(req, { action: 'status_change', entityType: 'member_training_plan', entityId: id, previous: { status: current.status }, next: { status } });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});
