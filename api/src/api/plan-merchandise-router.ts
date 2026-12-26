/**
 * #4206 stage 3 — the routes of a Membership Plan's Merchandise grants (the I/O half is
 * `plan-merchandise-grants.ts`, the rules `domain/merchandiseDelivery.ts`).
 *
 * Mounted at `/plan-merchandise` behind the Members module and `membership.members`, exactly as a
 * bought Merchandise purchase's delivery routes are (`/members/:memberId/product-purchases`), with
 * Deliver and Close Delivery behind the Members write. A grant of another gym is a 404.
 *
 *   GET  /plan-merchandise?user_membership_id=N        the grants of one plan assignment
 *   GET  /plan-merchandise/:id/deliveries              one grant's Delivery History and summary
 *   POST /plan-merchandise/:id/deliveries              Deliver `{ mode, quantity?, expected_delivered_quantity }`
 *   POST /plan-merchandise/:id/delivery/close          Close Delivery `{ expected_delivered_quantity }`
 */
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { assignedRecordParam, memberScope } from '../infra/memberScope';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor, SYSTEM_ACTOR } from '../domain/auditActor';
import {
  closePlanGrantDelivery, loadPlanGrantHistory, loadPlanMerchandiseGrants, recordPlanGrantDelivery,
} from './plan-merchandise-grants';

export const planMerchandiseRouter = Router();
planMerchandiseRouter.param('id', assignedRecordParam('plan_merchandise_grants', 'Merchandise grant not found'));

function positiveId(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

planMerchandiseRouter.get('/', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const assignmentId = positiveId(req.query.user_membership_id);
  if (assignmentId == null) return res.status(400).json({ error: 'user_membership_id is required' });
  try {
    res.json({ grants: await loadPlanMerchandiseGrants(ctx.gymId, assignmentId, memberScope(ctx)) });
  } catch (err) { next(err); }
});

planMerchandiseRouter.get('/:id/deliveries', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: 'Merchandise grant not found' });
  try {
    const history = await loadPlanGrantHistory(gymId, id);
    if (!history) return res.status(404).json({ error: 'Merchandise grant not found' });
    res.json(history);
  } catch (err) { next(err); }
});

async function audit(req: any, action: 'deliver' | 'close_delivery', grantId: number, summary: object) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<{ anchor_plan_snapshot_id: number; member_id: number }>(
    'SELECT anchor_plan_snapshot_id, member_id FROM plan_merchandise_grants WHERE id = ? AND gym_id = ?', [grantId, gymId]);
  if (!rows[0]) return;
  recordAudit(req, {
    action, entityType: 'user_membership', entityId: Number(rows[0].anchor_plan_snapshot_id),
    next: { plan_merchandise_grant: grantId, member_id: Number(rows[0].member_id), ...summary },
  });
}

planMerchandiseRouter.post('/:id/deliveries', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: 'Merchandise grant not found' });
  try {
    const actor = resolveRequestActor(tenantCtx) ?? SYSTEM_ACTOR;
    const body = req.body ?? {};
    const outcome = await db.transaction((tx) => recordPlanGrantDelivery(tx, tenantCtx.gymId, id, {
      mode: body.mode, quantity: body.quantity, expected_delivered_quantity: body.expected_delivered_quantity,
    }, actor));
    if (!outcome.ok) return res.status(outcome.http).json({ error: outcome.message, code: outcome.code });
    await audit(req, 'deliver', id, outcome.summary);
    res.status(201).json({ id, ...outcome.summary });
  } catch (err) { next(err); }
});

planMerchandiseRouter.post('/:id/delivery/close', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: 'Merchandise grant not found' });
  try {
    const actor = resolveRequestActor(tenantCtx) ?? SYSTEM_ACTOR;
    const outcome = await db.transaction((tx) =>
      closePlanGrantDelivery(tx, tenantCtx.gymId, id, req.body?.expected_delivered_quantity, actor));
    if (!outcome.ok) return res.status(outcome.http).json({ error: outcome.message, code: outcome.code });
    await audit(req, 'close_delivery', id, outcome.summary);
    res.json({ id, ...outcome.summary });
  } catch (err) { next(err); }
});
