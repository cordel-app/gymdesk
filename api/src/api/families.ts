import { Router, Request, Response, NextFunction } from 'express';
import { db, Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { JOIN_PAYMENT_MESSAGES, PAYER_CHANGE_MESSAGES, REMOVAL_PAYER_WITHOUT_CARD_MESSAGE } from '../domain/familyPayerChange';
import { checkFamilyPayerChange, checkJoiningMemberPayments } from './family-payer-change';
import { methodForNewEvent } from './billing-event-method-default';
import { createSoloFamily } from './family-membership';
import { repointFamilyLedger } from './family-wallet';
import { isFamilyViewer, parseViewerInput } from '../domain/familyViewer';
import { closeViewerGrants, setFamilyViewer } from './family-viewer';
import { loadFamilyMemberJoin, loadFamilyMemberRemoval, removalAnalysisJson } from './family-member-removal';
import { REMOVAL_BLOCKED_MESSAGE } from '../domain/familyMemberRemoval';
import { JOIN_BLOCKED_MESSAGE, JOIN_CONFIRMATION_MESSAGE } from '../domain/familyMemberJoin';
import { MoveRefusal, moveJoiningMemberItems, moveRemovedMemberItems } from './family-member-move';
import { loadPendingPayments } from './family-pending-payments';

/**
 * #2123 stage 1: Family, a first-class entity independent of Product Sets. Mounted at
 * /members/:memberId/family (mergeParams) — `:memberId` is any member of the family, or
 * the member a family is being created for. A member belongs to at most one family; a
 * family has exactly one owner (UNIQUE `owner_key` + the transactional checks here).
 * Nothing in stage 1 changes who pays: the owner is reported as the future payer only.
 *
 * #2670 stage 1: every member belongs to a family, so no route here leaves one without:
 * a member alone in their own family may be added to another (their solo family is
 * removed), a member removed from a family gets a solo family of their own
 * (`createSoloFamily()`), and a solo family cannot be emptied (409 `family_required`).
 *
 * #4486: a family cannot be dissolved — there is no `DELETE /` here. Staff split a family
 * by removing its members one by one.
 *
 * #4483 stage 1: a non-owner included in a shared plan or a shared recurring Product of the
 * family cannot be removed (409 `removal_blocked`, `GET /members/:otherId/removal` previews it).
 * #4483 stage 2: a removal moves the member's individual plans and recurring Products to an
 * Active Product Set of their own (`moveRemovedMemberItems()`), in the same transaction.
 *
 * #4485: the inverse on a join. A member joining with individual plans or recurring Products hands
 * them to the destination owner (`moveJoiningMemberItems()`) and is left with an empty Active set;
 * the join is refused while it would split a shared item (409 `join_blocked`) and, when anything
 * moves, until the caller confirms the transfer (`confirm_transfer: true`, else 409
 * `join_confirmation_required`). `GET /members/joining/:otherId` previews it for the Admin's modal.
 *
 * #4642: a join is decided by the joining member's source-family eligibility only — no shared item
 * (`join_blocked`), not the owner of a family with others (`already_in_family`), and no payment in
 * flight or past, unsettled charge of their own (`payment_in_flight`, `unsettled_payments`). The
 * destination owner's stored card is never asked for, and no card moves.
 */
export const familiesRouter = Router({ mergeParams: true });

class FamilyError extends Error {
  constructor(
    public status: number, public code: string, message: string, public memberIds?: number[],
    public extra?: Record<string, unknown>,
  ) { super(message); }
}

/** #2123 stage 4: refuse a change of payer that would strand a billable obligation. */
async function assertPayerChangeSafe(
  tx: Tx, gymId: string, newPayers: Map<number, number>, opts: { pastDueBefore?: string } = {},
) {
  const block = await checkFamilyPayerChange(tx, gymId, newPayers, opts);
  if (!block) return;
  const message = opts.pastDueBefore != null && block.code === 'payer_without_card'
    ? REMOVAL_PAYER_WITHOUT_CARD_MESSAGE : PAYER_CHANGE_MESSAGES[block.code];
  throw new FamilyError(409, block.code, message, block.memberIds);
}

type Q = Pick<Tx, 'query'> | typeof db;

/**
 * #4645 stage 2: before a family's owner changes (stage 4: and before a member joins or leaves a
 * family), every still-open Billing Event of its members
 * (`scheduled`, `pending`, `failed`, `overdue`, or an unstatused charge, never cancelled and with no
 * completed payment) whose payer is not recorded gets the payer it
 * resolves to now — the outgoing owner — so the nightly run, Retry and Pay now keep charging
 * them. A recorded payer is never touched, nor is a settled row (`recordedPayer()` already reads
 * those as the beneficiary's), so no history is rewritten.
 */
async function freezeOpenEventPayers(tx: Tx, gymId: string, familyId: number, actor: string | null) {
  await tx.query(
    `UPDATE billing_events be
        JOIN family_members fm ON fm.member_id = be.member_id AND fm.gym_id = be.gym_id AND fm.family_id = ?
        JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
        SET be.payer_member_id = fo.member_id, be.modified_at = UTC_TIMESTAMP(), be.modified_by = ?
      WHERE be.gym_id = ? AND be.payer_member_id IS NULL AND be.cancelled_at IS NULL
        AND (be.status IN ('scheduled', 'pending', 'failed', 'overdue')
             OR (be.status IS NULL AND be.event_type IN ('charge_created', 'failed_billing')))
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr
                         WHERE pr.billing_event_id = be.id AND pr.status = 'completed')`,
    [familyId, actor, gymId]);
}

async function loadMember(q: Q, gymId: string, memberId: unknown) {
  const id = Number(memberId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const { rows } = await q.query<{ id: number; name: string; email: string }>(
    'SELECT id, name, email FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [id, gymId]);
  return rows[0] ?? null;
}

async function familyOf(q: Q, gymId: string, memberId: number, lock = false) {
  const { rows } = await q.query<{ family_id: number }>(
    'SELECT family_id FROM family_members WHERE member_id = ? AND gym_id = ?', [memberId, gymId]);
  if (rows.length === 0) return null;
  const familyId = rows[0].family_id;
  const { rows: fam } = await q.query<{ id: number; name: string }>(
    `SELECT id, name FROM families WHERE id = ? AND gym_id = ?${lock ? ' FOR UPDATE' : ''}`, [familyId, gymId]);
  return fam[0] ?? null;
}

const FAMILY_REQUIRED = 'Every member belongs to a family; a member alone in their family cannot leave it';

/** How many members a family holds. */
async function familySize(q: Q, gymId: string, familyId: number) {
  const { rows } = await q.query<{ c: number }>(
    'SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND gym_id = ?', [familyId, gymId]);
  return Number(rows[0]?.c ?? 0);
}

async function shape(q: Q, gymId: string, family: { id: number; name: string }) {
  const { rows: members } = await q.query<{ member_id: number; name: string; email: string; is_owner: number; is_viewer: number; image_url: string | null; image_thumbnail_url: string | null; modified_at: string | null; joined_at: Date | string | null }>(
    `SELECT fm.member_id, m.name, m.email, fm.is_owner, fm.is_viewer, m.image_url, m.image_thumbnail_url, m.modified_at,
            fm.created_at AS joined_at
       FROM family_members fm JOIN members m ON m.id = fm.member_id
      WHERE fm.family_id = ? AND fm.gym_id = ?
      ORDER BY fm.is_owner DESC, m.name ASC`, [family.id, gymId]);
  const owner = members.find((m) => m.is_owner === 1) ?? null;
  return {
    id: family.id,
    name: family.name,
    owner_member_id: owner?.member_id ?? null,
    // The owner is the payer of family purchases once payer resolution lands (stage 2).
    payer_member_id: owner?.member_id ?? null,
    members: members.map((m) => ({ member_id: m.member_id, name: m.name, email: m.email, is_owner: m.is_owner === 1, is_viewer: isFamilyViewer(m), image_url: m.image_url, image_thumbnail_url: m.image_thumbnail_url, modified_at: m.modified_at,
      // #4645: when this person joined their current family (`family_members.created_at`, UTC).
      joined_at: m.joined_at ? new Date(m.joined_at).toISOString() : null })),
  };
}

function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof FamilyError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.memberIds ? { member_ids: err.memberIds } : {}), ...(err.extra ?? {}) });
      if (err instanceof MoveRefusal) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra ?? {}) });
      next(err);
    }
  };
}

familiesRouter.get('/', handle(async (req, res) => {
  const { gymId } = getTenantContext(req);
  const member = await loadMember(db, gymId, (req.params as any).memberId);
  if (!member) throw new FamilyError(404, 'member_not_found', 'Member not found');
  const family = await familyOf(db, gymId, member.id);
  res.json({ family: family ? await shape(db, gymId, family) : null });
}));

familiesRouter.post('/', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const rawName = (req.body as any)?.name;
  if (rawName != null && (typeof rawName !== 'string' || rawName.length > 255)) {
    throw new FamilyError(400, 'invalid_name', 'name must be a string of at most 255 characters');
  }
  const out = await db.transaction(async (tx) => {
    const member = await loadMember(tx, gymId, (req.params as any).memberId);
    if (!member) throw new FamilyError(404, 'member_not_found', 'Member not found');
    if (await familyOf(tx, gymId, member.id)) {
      throw new FamilyError(409, 'already_in_family', 'The member already belongs to a family');
    }
    const name = (typeof rawName === 'string' && rawName.trim()) || member.name;
    const fam = await tx.query('INSERT INTO families (gym_id, name, created_by) VALUES (?, ?, ?)', [gymId, name, actor]);
    await tx.query(
      'INSERT INTO family_members (gym_id, family_id, member_id, is_owner, created_by) VALUES (?, ?, ?, 1, ?)',
      [gymId, fam.insertId, member.id, actor]);
    return shape(tx, gymId, { id: fam.insertId, name });
  });
  recordAudit(req, { action: 'create', entityType: 'family', entityId: out.id, next: out });
  res.status(201).json({ family: out });
}));

familiesRouter.put('/', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const name = (req.body as any)?.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 255) {
    throw new FamilyError(400, 'invalid_name', 'name is required (at most 255 characters)');
  }
  const { previous, next } = await db.transaction(async (tx) => {
    const family = await familyOf(tx, gymId, Number((req.params as any).memberId), true);
    if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
    const prev = await shape(tx, gymId, family);
    await tx.query('UPDATE families SET name = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [name.trim(), actor, family.id, gymId]);
    return { previous: prev, next: await shape(tx, gymId, { id: family.id, name: name.trim() }) };
  });
  recordAudit(req, { action: 'update', entityType: 'family', entityId: next.id, previous, next });
  res.json({ family: next });
}));

familiesRouter.post('/members', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const confirmTransfer = (req.body as any)?.confirm_transfer === true;
  const { previous, next, moved } = await db.transaction(async (tx) => {
    const family = await familyOf(tx, gymId, Number((req.params as any).memberId), true);
    if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
    const added = await loadMember(tx, gymId, (req.body as any)?.member_id);
    if (!added) throw new FamilyError(404, 'member_not_found', 'Member not found');
    const current = await familyOf(tx, gymId, added.id, true);
    if (current) {
      // #2670: a member alone in their own family joins another one; a member of a
      // family with others still has to leave it first.
      if (current.id === family.id || await familySize(tx, gymId, current.id) > 1) {
        throw new FamilyError(409, 'already_in_family', 'The member already belongs to a family');
      }
    }
    const prev = await shape(tx, gymId, family);
    // #4485: the joining member's individual plans and recurring Products go to the destination owner,
    // after the caller confirmed it; their own set's new Active version is left empty.
    let transferred: Record<string, unknown> | null = null;
    if (current) {
      const analysis = await loadFamilyMemberJoin(tx, gymId, current.id, added.id);
      const join = removalAnalysisJson(analysis);
      if (!join.can_remove) {
        throw new FamilyError(409, 'join_blocked', JOIN_BLOCKED_MESSAGE, undefined, { blocking: join.blocking });
      }
      // #4642: only the joining member's own payments decide the join — a payment in flight or a past,
      // unsettled charge refuses it; the destination owner's stored card never does.
      const today = new Date().toISOString().slice(0, 10);
      const paymentBlock = await checkJoiningMemberPayments(tx, gymId, added.id, today);
      if (paymentBlock) throw new FamilyError(409, paymentBlock, JOIN_PAYMENT_MESSAGES[paymentBlock], [added.id]);
      if (join.moving.plans.length + join.moving.products.length > 0) {
        if (!confirmTransfer) {
          throw new FamilyError(409, 'join_confirmation_required', JOIN_CONFIRMATION_MESSAGE, undefined, { moving: join.moving });
        }
        const ownerId = prev.owner_member_id;
        if (ownerId == null) throw new FamilyError(409, 'family_without_owner', 'The family has no owner to take over the costs');
        const out = await moveJoiningMemberItems(tx, {
          gymId, destinationOwnerId: ownerId, analysis, actor, today,
        });
        const { rows: own } = await tx.query<{ id: number }>(
          "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, added.id]);
        transferred = {
          ...join.moving, product_set_id: out.departingProductSetId,
          joining_member_product_set_id: own[0] ? Number(own[0].id) : null,
        };
      }
      // #4645 stage 4: the charges they owe stay theirs — an open event with no recorded payer gets
      // the payer it resolves to now (them, the owner of their solo family) before they join.
      await freezeOpenEventPayers(tx, gymId, current.id, actor);
      // Read while the member still belongs to it; their solo family goes once they join.
      await tx.query('DELETE FROM family_members WHERE family_id = ? AND gym_id = ?', [current.id, gymId]);
      // #4645 stage 3: a member who changes family keeps no Viewer grant period open.
      await closeViewerGrants(tx, gymId, added.id, actor);
    }
    await tx.query(
      'INSERT INTO family_members (gym_id, family_id, member_id, is_owner, created_by) VALUES (?, ?, ?, 0, ?)',
      [gymId, family.id, added.id, actor]);
    if (current) {
      // #2670 stage 2: the joining member's Professional Services ledger joins the family wallet.
      await repointFamilyLedger(tx, gymId, current.id);
      await tx.query('DELETE FROM families WHERE id = ? AND gym_id = ?', [current.id, gymId]);
    }
    await tx.query('UPDATE families SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [actor, family.id, gymId]);
    return { previous: prev, next: await shape(tx, gymId, family), moved: transferred };
  });
  recordAudit(req, {
    action: 'add_member', entityType: 'family', entityId: next.id, previous, next: moved ? { ...next, moved } : next,
  });
  res.status(201).json({ family: next, moved });
}));

familiesRouter.put('/owner', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { previous, next } = await db.transaction(async (tx) => {
    const family = await familyOf(tx, gymId, Number((req.params as any).memberId), true);
    if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
    const prev = await shape(tx, gymId, family);
    const newOwnerId = Number((req.body as any)?.member_id);
    if (!prev.members.some((m) => m.member_id === newOwnerId)) {
      throw new FamilyError(400, 'not_a_family_member', 'The new owner must be a member of the family');
    }
    if (prev.owner_member_id !== newOwnerId) {
      // #4645 stage 2: the change is allowed with pending charges — none of them moves. An open
      // event with no recorded payer gets the payer it had until now, so the new owner pays only
      // what is written after the change.
      await freezeOpenEventPayers(tx, gymId, family.id, actor);
      // Two statements inside the transaction: clear first so the one-owner key never collides.
      // No stored card, billing event or payment record moves with the ownership.
      await tx.query('UPDATE family_members SET is_owner = 0 WHERE family_id = ? AND gym_id = ?', [family.id, gymId]);
      // #4309: the new owner is no longer a Viewer (an owner reads everything already).
      await tx.query('UPDATE family_members SET is_owner = 1, is_viewer = 0 WHERE family_id = ? AND gym_id = ? AND member_id = ?',
        [family.id, gymId, newOwnerId]);
      // #4645 stage 3: and their Viewer grant period ends.
      await closeViewerGrants(tx, gymId, newOwnerId, actor);
      await tx.query('UPDATE families SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
        [actor, family.id, gymId]);
    }
    return { previous: prev, next: await shape(tx, gymId, family) };
  });
  recordAudit(req, { action: 'change_owner', entityType: 'family', entityId: next.id, previous, next });
  res.json({ family: next });
}));

/**
 * PUT /members/:memberId/family/members/:otherId/viewer — #4405. Staff give
 * (`{ is_viewer: true }`) or remove (`false`) the #4309 Viewer role of a non-owner
 * member of `:memberId`'s family, through the one writer the Members App's owner
 * route uses. It changes no owner, payer or payment responsibility. Audited against
 * the family as the owner's change is.
 */
familiesRouter.put('/members/:otherId/viewer', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const memberId = Number((req.params as any).memberId);
  const otherId = Number((req.params as any).otherId);
  if (!Number.isInteger(memberId) || memberId <= 0 || !Number.isInteger(otherId) || otherId <= 0) {
    throw new FamilyError(400, 'invalid_member_id', 'Invalid member id');
  }
  const parsed = parseViewerInput(req.body);
  if (!parsed.ok) throw new FamilyError(400, 'invalid_body', parsed.error);
  const member = await loadMember(db, gymId, memberId);
  if (!member) throw new FamilyError(404, 'member_not_found', 'Member not found');
  const out = await setFamilyViewer(gymId, { kind: 'staff', familyMemberId: memberId }, otherId, parsed.isViewer, resolveRequestActor(ctx));
  if (!out.ok) throw new FamilyError(out.refusal.status, out.refusal.code, out.refusal.message);
  if (out.previous !== parsed.isViewer) {
    recordAudit(req, {
      action: parsed.isViewer ? 'grant_viewer' : 'remove_viewer', entityType: 'family', entityId: out.familyId,
      previous: { member_id: otherId, is_viewer: out.previous }, next: { member_id: otherId, is_viewer: parsed.isViewer },
    });
  }
  const family = await familyOf(db, gymId, memberId);
  res.json({ family: family ? await shape(db, gymId, family) : null });
}));

/**
 * GET /members/:memberId/family/members/:otherId/removal — #4483 stage 1. What removing the
 * non-owner `:otherId` from `:memberId`'s family would block (a shared plan or a shared
 * recurring Product they are included in) and what it would move with them (their individual
 * plans and standalone recurring Products held in another member's set). Read-only; the
 * Admin's Remove member modals draw it. `can_remove` is false for the owner too.
 */
// #4787: a preview of a write, so only for who can make it (both previews show the other person's plans).
familiesRouter.get('/members/:otherId/removal', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const { gymId } = getTenantContext(req);
  const family = await familyOf(db, gymId, Number((req.params as any).memberId));
  if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
  const current = await shape(db, gymId, family);
  const otherId = Number((req.params as any).otherId);
  const target = current.members.find((m) => m.member_id === otherId);
  if (!target) throw new FamilyError(404, 'not_a_family_member', 'The member does not belong to this family');
  const analysis = removalAnalysisJson(await loadFamilyMemberRemoval(db, gymId, family.id, otherId));
  // #4645 stage 4: what the family's owner still owes stays theirs once the member leaves.
  const today = new Date().toISOString().slice(0, 10);
  const pending = current.owner_member_id != null
    ? await loadPendingPayments(db, gymId, current.owner_member_id, today) : null;
  res.json({ removal: {
    member_id: otherId, ...analysis, can_remove: analysis.can_remove && !target.is_owner && current.members.length > 1,
    pending_payments: pending,
  } });
}));

/**
 * GET /members/:memberId/family/members/joining/:otherId — #4485. What adding `:otherId` to
 * `:memberId`'s family would block (a shared plan or shared recurring Product of their own) and what
 * it would hand to the family's owner (their individual plans and standalone recurring Products).
 * Read-only; the Admin's confirmation modal draws it, with the joining member's name and thumbnail.
 * `can_join` is false too when the member already belongs to a family with others (#2670).
 */
familiesRouter.get('/members/joining/:otherId', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const { gymId } = getTenantContext(req);
  const family = await familyOf(db, gymId, Number((req.params as any).memberId));
  if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
  const joining = await loadMember(db, gymId, (req.params as any).otherId);
  if (!joining) throw new FamilyError(404, 'member_not_found', 'Member not found');
  const { rows: who } = await db.query<{ image_thumbnail_url: string | null; image_url: string | null; modified_at: string | null }>(
    'SELECT image_url, image_thumbnail_url, modified_at FROM members WHERE id = ? AND gym_id = ?', [joining.id, gymId]);
  const current = await familyOf(db, gymId, joining.id);
  const eligible = current == null
    || (current.id !== family.id && await familySize(db, gymId, current.id) <= 1);
  const analysis = current
    ? removalAnalysisJson(await loadFamilyMemberJoin(db, gymId, current.id, joining.id))
    : { can_remove: true, blocking: { plans: [], products: [] }, moving: { plans: [], products: [] } };
  const owner = await shape(db, gymId, family);
  const { can_remove: canJoin, ...rest } = analysis;
  // #4645 stage 4: what the joining member owes stays theirs; nothing of it goes to the family's owner.
  const pending = await loadPendingPayments(db, gymId, joining.id, new Date().toISOString().slice(0, 10));
  res.json({
    join: {
      member_id: joining.id, name: joining.name,
      image_url: who[0]?.image_url ?? null, image_thumbnail_url: who[0]?.image_thumbnail_url ?? null,
      modified_at: who[0]?.modified_at ?? null,
      owner_member_id: owner.owner_member_id,
      ...rest,
      can_join: canJoin && eligible,
      requires_confirmation: rest.moving.plans.length + rest.moving.products.length > 0,
      pending_payments: pending,
    },
  });
}));

familiesRouter.delete('/members/:otherId', requireModuleWrite('MEMBERS'), handle(async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const out = await db.transaction(async (tx) => {
    const family = await familyOf(tx, gymId, Number((req.params as any).memberId), true);
    if (!family) throw new FamilyError(404, 'family_not_found', 'The member does not belong to a family');
    const prev = await shape(tx, gymId, family);
    const otherId = Number((req.params as any).otherId);
    const target = prev.members.find((m) => m.member_id === otherId);
    if (!target) throw new FamilyError(404, 'not_a_family_member', 'The member does not belong to this family');
    if (target.is_owner && prev.members.length > 1) {
      throw new FamilyError(409, 'owner_cannot_be_removed',
        'Change the family owner before removing the current owner');
    }
    if (prev.members.length === 1) throw new FamilyError(409, 'family_required', FAMILY_REQUIRED);
    // #4483 stage 1: a member included in a shared plan or a shared recurring Product of the family
    // is not separated from it; the refusal names what blocks, for the Admin's modal.
    const analysis = await loadFamilyMemberRemoval(tx, gymId, family.id, otherId);
    const removal = removalAnalysisJson(analysis);
    if (!removal.can_remove) {
      throw new FamilyError(409, 'removal_blocked', REMOVAL_BLOCKED_MESSAGE, undefined, { blocking: removal.blocking });
    }
    // #4483 stage 2: their individual plans and recurring Products leave the other members' sets for
    // a new Active set of their own, with the future billing regenerated on both sides.
    const today = new Date().toISOString().slice(0, 10);
    const moved = await moveRemovedMemberItems(tx, {
      gymId, departingMemberId: otherId, analysis, actor, today,
    });
    // Checked after the move, so the obligations the member now pays for themself count. #4560: only
    // past, unsettled charges block a card-less member; future scheduled ones never do.
    await assertPayerChangeSafe(tx, gymId, new Map([[otherId, otherId]]), { pastDueBefore: today });
    // #4645 stage 4: what the owner pays stays theirs — an open event with no recorded payer gets the
    // payer it resolves to now (the owner) before the member leaves, so the departing member never inherits it.
    await freezeOpenEventPayers(tx, gymId, family.id, actor);
    await tx.query('DELETE FROM family_members WHERE family_id = ? AND gym_id = ? AND member_id = ?', [family.id, gymId, otherId]);
    // #4645 stage 3: leaving the family ends their Viewer grant period.
    await closeViewerGrants(tx, gymId, otherId, actor);
    await createSoloFamily(tx, gymId, otherId, target.name, actor);
    // #4645 stage 4: the charges regenerated for what they took with them were written while they still
    // belonged to the family, so they resolved its owner as payer; they are the member's own from now on.
    if (moved.departingProductSetId != null) {
      // #4904: and so is how they are collected: with this member's Default Payment Method, not the owner's.
      await tx.query(
        `UPDATE billing_events be SET be.payer_member_id = ?, be.payment_method = ?, be.modified_at = UTC_TIMESTAMP(), be.modified_by = ?
          WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'charge_created' AND be.billing_date > ?
            AND be.cancelled_at IS NULL AND (be.payer_member_id IS NULL OR be.payer_member_id <> ?)
            AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)`,
        [otherId, await methodForNewEvent(tx, gymId, otherId), actor, gymId, moved.departingProductSetId, today, otherId]);
    }
    await tx.query('UPDATE families SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [actor, family.id, gymId]);
    return { previous: prev, next: await shape(tx, gymId, family), id: family.id, moved: { ...removal.moving, product_set_id: moved.departingProductSetId } };
  });
  recordAudit(req, {
    action: 'remove_member', entityType: 'family', entityId: out.id, previous: out.previous,
    next: { ...out.next, moved: out.moved },
  });
  res.json({ family: out.next, moved: out.moved });
}));
