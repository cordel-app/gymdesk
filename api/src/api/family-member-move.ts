import type { Tx } from '../infra/db';
import type { RemovalAnalysis } from '../domain/familyMemberRemoval';
import { createDraft } from './product-sets';
import { cloneConfiguration } from './product-set-bridge';
import { linkPlanSnapshotToProductSet } from './plan-snapshot-add';
import { copyProductApplications } from './product-promotion-writer';
import { activateWithEvents } from './product-set-configuration';
import { loadEditLock } from './product-set-checkout';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';

/**
 * #4483 stage 2 — the Product Set and billing half of removing a member from their family.
 *
 * `domain/familyMemberRemoval.ts` decides what *moves*: a running plan covering the departing member
 * alone, and a standalone recurring line assigned to them, held in another member's Active Product
 * Set. This module carries those items across, inside the removal's own transaction:
 *
 *  - every **source** set (another member's Active set holding a moving item) gets a new Active
 *    version without the moving items — the rest of its configuration linked unchanged — and its
 *    future Billing Events are regenerated (`activateWithEvents()`: the obsolete unattempted ones
 *    after today deleted, the window materialised again);
 *  - the **departing member** gets a new Active version of their own set (v1 of a new one when they
 *    hold none) that links the moving plan snapshots (the assignment's latest version, never a copy:
 *    earlier versions stay linked to the sets that had them) and recurring lines, and their future
 *    events are generated on schedules of their own with the same calendar.
 *
 * No plan or Product snapshot is created. The moved snapshot rows are re-pointed in place at the new
 * payer (`member_id`) and the payer's schedules (`schedule_id`), because both are owner-scoped
 * (`product_set_schedules` is `UNIQUE (owner_member_id, schedule_key)`). Paid and attempted events and
 * every payment row stay exactly where they are.
 *
 * Refusals (thrown as `MoveRefusal`, so the transaction rolls back and nothing moves):
 *  - `removal_billing_due` — the payer's ledger holds an event of a moving item's schedule, dated
 *    today or later, that the regeneration keeps (due today; attempted, cancelled or already paid).
 *    That period stays the current payer's and the regeneration could not tell it is covered, so the
 *    departing member would be billed for it a second time. Retrying once the date has passed moves
 *    everything cleanly;
 *  - `edit_locked` — a payer involved has an unresolved past-due charge (the edit lock every Product
 *    Set edit honours, `loadEditLock()`);
 *  - `in_flight` — a payer involved has a cart (Draft or Pending Payment set) open.
 */

/**
 * #4485 — the same move serves a join, inverted: the **recipient** is the destination family's owner,
 * the source set is the joining member's own, and its new version is left without the moving items
 * (empty, once every blocking item has refused the join). The rest is identical; only the wording of
 * a refusal and its `*_billing_due` code name the action.
 */
export type MovePurpose = 'removal' | 'join';

const REFUSAL_WORDING: Record<MovePurpose, { verb: string; dueCode: string; dueTaker: string }> = {
  removal: { verb: 'removing the member', dueCode: 'removal_billing_due', dueTaker: 'this member would take with them' },
  join: { verb: 'adding the member', dueCode: 'join_billing_due', dueTaker: 'the family owner would take over' },
};

export class MoveRefusal extends Error {
  constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

export interface MoveResult {
  /** The recipient's new Active Product Set (the departing member's, on a removal), or null when nothing moved. */
  departingProductSetId: number | null;
  /** The new Active version of every source set, keyed by the set it supersedes. */
  remainingProductSetIds: Record<number, number>;
}

const dateOnly = (v: unknown): string | null =>
  v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

interface SourceSet {
  id: number;
  ownerMemberId: number;
  startsAt: string;
  endsAt: string | null;
  /** The moving assignments (anchors) and line rows this set holds. */
  anchors: Set<number>;
  lineRows: Set<number>;
}

interface PlanLink { snapshotId: number; anchor: number | null; membershipPlanId: number | null; entitlementOnly: boolean;
  startsAt: string | null; endsAt: string | null }

async function planLinks(tx: Tx, gymId: string, setId: number): Promise<PlanLink[]> {
  const { rows } = await tx.query<any>(
    `SELECT s.id, s.anchor_plan_snapshot_id, s.membership_plan_id, j.entitlement_only, s.starts_at, s.ends_at
       FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.gym_id = ? ORDER BY j.id`, [setId, gymId]);
  return rows.map((r: any) => ({
    snapshotId: Number(r.id),
    anchor: r.anchor_plan_snapshot_id != null ? Number(r.anchor_plan_snapshot_id) : null,
    membershipPlanId: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
    entitlementOnly: Number(r.entitlement_only) === 1,
    startsAt: dateOnly(r.starts_at),
    endsAt: dateOnly(r.ends_at),
  }));
}

/** The schedules the moving items bill on, in their current payer's name. */
async function movingScheduleIds(tx: Tx, gymId: string, snapshotIds: number[], lineRowIds: number[]): Promise<number[]> {
  const ids = new Set<number>();
  if (snapshotIds.length > 0) {
    const { rows } = await tx.query<{ schedule_id: number | null }>(
      `SELECT schedule_id FROM plan_snapshots WHERE gym_id = ? AND id IN (${placeholders(snapshotIds.length)})
       UNION SELECT schedule_id FROM plan_periodical_snapshots
        WHERE gym_id = ? AND plan_snapshot_id IN (${placeholders(snapshotIds.length)})`,
      [gymId, ...snapshotIds, gymId, ...snapshotIds]);
    for (const r of rows) if (r.schedule_id != null) ids.add(Number(r.schedule_id));
  }
  if (lineRowIds.length > 0) {
    const { rows } = await tx.query<{ schedule_id: number | null }>(
      `SELECT schedule_id FROM product_periodical_snapshots WHERE gym_id = ? AND id IN (${placeholders(lineRowIds.length)})`,
      [gymId, ...lineRowIds]);
    for (const r of rows) if (r.schedule_id != null) ids.add(Number(r.schedule_id));
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * The dates on which the payer's ledger holds an event of one of `scheduleIds`, dated today or later,
 * that a regeneration keeps. `replaceFutureScheduledEvents()` deletes only a scheduled charge after
 * today that nobody attempted or cancelled; anything else stays (a charge due today, an attempted or
 * cancelled one, a paid initial payment for a period that has not started) and still answers for its
 * period in the old payer's name.
 */
async function keptChargeDates(tx: Tx, gymId: string, scheduleIds: number[], today: string): Promise<string[]> {
  if (scheduleIds.length === 0) return [];
  const { rows } = await tx.query<{ billing_date: unknown }>(
    `SELECT DISTINCT be.billing_date FROM billing_events be
      WHERE be.gym_id = ? AND be.event_type <> 'status_changed' AND be.billing_date >= ?
        AND (be.schedule_id IN (${placeholders(scheduleIds.length)})
             OR EXISTS (SELECT 1 FROM billing_event_lines bl WHERE bl.billing_event_id = be.id
                         AND bl.schedule_id IN (${placeholders(scheduleIds.length)})))
        AND NOT (${onScheduleSql('be')} AND be.billing_date > ? AND be.cancelled_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)
                 -- #4696: a line its payer pre-paid is settled in that payer's name; it cannot be regenerated in another's.
                 AND NOT EXISTS (SELECT 1 FROM billing_event_lines pl WHERE pl.billing_event_id = be.id AND pl.prepaid_by_line_id IS NOT NULL))
      ORDER BY be.billing_date`,
    [gymId, today, ...scheduleIds, ...scheduleIds, today]);
  return rows.map((r) => dateOnly(r.billing_date) as string);
}

/**
 * The departing member's schedule billing on the same calendar as `oldScheduleId` (same anchor and
 * cadence, so every period keeps its dates): theirs when they hold one, else a new one opened by
 * `productSetId` under the old key (suffixed when they already use that key for another calendar).
 */
async function mirrorSchedule(tx: Tx, gymId: string, memberId: number, productSetId: number, oldScheduleId: number): Promise<number> {
  const { rows: old } = await tx.query<any>(
    'SELECT schedule_key, anchor_date, cadence_interval, cadence_unit FROM product_set_schedules WHERE id = ? AND gym_id = ?',
    [oldScheduleId, gymId]);
  if (!old[0]) throw new Error(`Schedule ${oldScheduleId} not found`);
  const { rows: mine } = await tx.query<any>(
    `SELECT id, schedule_key, anchor_date, cadence_interval, cadence_unit FROM product_set_schedules
      WHERE gym_id = ? AND owner_member_id = ? ORDER BY id FOR UPDATE`, [gymId, memberId]);
  const anchor = dateOnly(old[0].anchor_date);
  const same = mine.find((s: any) => dateOnly(s.anchor_date) === anchor
    && Number(s.cadence_interval) === Number(old[0].cadence_interval) && String(s.cadence_unit) === String(old[0].cadence_unit));
  if (same) return Number(same.id);
  const taken = new Set(mine.map((s: any) => String(s.schedule_key)));
  const key = taken.has(String(old[0].schedule_key))
    ? `${old[0].schedule_key}-${oldScheduleId}`.slice(0, 40) : String(old[0].schedule_key);
  const { insertId } = await tx.query(
    `INSERT INTO product_set_schedules
       (gym_id, opened_by_product_set_id, owner_member_id, schedule_key, anchor_date, cadence_interval, cadence_unit)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [gymId, productSetId, memberId, key, anchor, old[0].cadence_interval, old[0].cadence_unit]);
  return Number(insertId);
}

function refuseDraft(out: Awaited<ReturnType<typeof createDraft>>, purpose: MovePurpose): number {
  if (out.kind === 'in_flight') {
    throw new MoveRefusal(409, 'in_flight',
      `A member involved has a cart open; finish or discard it before ${REFUSAL_WORDING[purpose].verb}`, { product_set_id: out.productSetId });
  }
  return Number(out.productSet.id);
}

function refuseActivation(out: { kind: string }): void {
  if (out.kind !== 'ok') throw new MoveRefusal(409, 'not_activated', `The new Product Set could not be activated: ${out.kind}`);
}

export async function moveRemovedMemberItems(tx: Tx, input: {
  gymId: string; departingMemberId: number; analysis: RemovalAnalysis; actor: string | null; today: string;
}): Promise<MoveResult> {
  return moveFamilyItems(tx, {
    gymId: input.gymId, recipientMemberId: input.departingMemberId, analysis: input.analysis,
    actor: input.actor, today: input.today, purpose: 'removal',
  });
}

/**
 * #4485 — a member joining a family hands their individual plans and recurring Products to the
 * destination family's owner; their own set's new Active version is left without them. See
 * `domain/familyMemberJoin.ts` for what moves.
 */
export async function moveJoiningMemberItems(tx: Tx, input: {
  gymId: string; destinationOwnerId: number; analysis: RemovalAnalysis; actor: string | null; today: string;
}): Promise<MoveResult> {
  return moveFamilyItems(tx, {
    gymId: input.gymId, recipientMemberId: input.destinationOwnerId, analysis: input.analysis,
    actor: input.actor, today: input.today, purpose: 'join',
  });
}

/** The move itself: `recipientMemberId` is who holds and pays for the moving items afterwards. */
async function moveFamilyItems(tx: Tx, input: {
  gymId: string; recipientMemberId: number; analysis: RemovalAnalysis; actor: string | null; today: string;
  purpose: MovePurpose;
}): Promise<MoveResult> {
  const { gymId, recipientMemberId: me, analysis, today, purpose } = input;
  const wording = REFUSAL_WORDING[purpose];
  const result: MoveResult = { departingProductSetId: null, remainingProductSetIds: {} };
  if (analysis.moving.plans.length === 0 && analysis.moving.products.length === 0) return result;

  // The source sets, locked, with what each one gives up.
  const sources = new Map<number, SourceSet>();
  const sourceOf = async (setId: number): Promise<SourceSet> => {
    const known = sources.get(setId);
    if (known) return known;
    const { rows } = await tx.query<any>(
      `SELECT id, owner_member_id, starts_at, ends_at FROM product_sets
        WHERE id = ? AND gym_id = ? AND status = 'active' FOR UPDATE`, [setId, gymId]);
    if (!rows[0]) throw new MoveRefusal(409, 'not_activated', 'A Product Set of the family changed; try again');
    const set: SourceSet = {
      id: Number(rows[0].id), ownerMemberId: Number(rows[0].owner_member_id),
      startsAt: dateOnly(rows[0].starts_at) as string, endsAt: dateOnly(rows[0].ends_at),
      anchors: new Set(), lineRows: new Set(),
    };
    sources.set(setId, set);
    return set;
  };
  for (const p of analysis.moving.plans) (await sourceOf(p.productSetId)).anchors.add(p.assignmentId);
  for (const l of analysis.moving.products) {
    if (l.lineSnapshotId == null) throw new Error('A moving line carries no snapshot row');
    (await sourceOf(l.productSetId)).lineRows.add(l.lineSnapshotId);
  }

  // Every snapshot of a moving assignment each source set links (the billable one, and any it
  // carries for entitlement only), in the set's order.
  const movingLinks = new Map<number, PlanLink[]>();
  const linksBySet = new Map<number, PlanLink[]>();
  for (const set of sources.values()) {
    const links = await planLinks(tx, gymId, set.id);
    linksBySet.set(set.id, links);
    movingLinks.set(set.id, links.filter((l) => l.anchor != null && set.anchors.has(l.anchor)));
  }
  const movingSnapshotIds = [...movingLinks.values()].flat().map((l) => l.snapshotId);
  const movingLineRows = [...sources.values()].flatMap((s) => [...s.lineRows]);

  // Guards, before anything is written.
  const oldSchedules = await movingScheduleIds(tx, gymId, movingSnapshotIds, movingLineRows);
  const due = await keptChargeDates(tx, gymId, oldSchedules, today);
  if (due.length > 0) {
    throw new MoveRefusal(409, wording.dueCode,
      `A charge for what ${wording.dueTaker} is due today or already being collected; try again once it is settled and its date has passed`,
      { billing_dates: due });
  }
  const payers = [...new Set([...[...sources.values()].map((s) => s.ownerMemberId), me])];
  for (const payer of payers) {
    const blocking = await loadEditLock(gymId, payer, today);
    if (blocking.length > 0) {
      throw new MoveRefusal(409, 'edit_locked',
        `A member involved has an unresolved past-due charge; settle it before ${wording.verb}`, { member_id: payer });
    }
  }

  // The new version of every source set: its configuration without the moving items.
  const remaining: Array<{ draftId: number; continues: number | null }> = [];
  for (const set of sources.values()) {
    const links = linksBySet.get(set.id) ?? [];
    const moves = (l: PlanLink) => l.anchor != null && set.anchors.has(l.anchor);
    const kept = links.filter((l) => !l.entitlementOnly && !moves(l));
    const firstBillable = links.find((l) => !l.entitlementOnly);
    const primaryMoved = firstBillable != null && moves(firstBillable);
    const first = kept[0] ?? null;
    const draftId = refuseDraft(await createDraft(tx, {
      gymId, ownerMemberId: set.ownerMemberId, membershipPlanId: first?.membershipPlanId ?? null,
      startsAt: set.startsAt, actor: { name: input.actor }, purchase: false,
    }), purpose);
    await cloneConfiguration(tx, gymId, set.id, draftId);
    if (set.anchors.size > 0) {
      const anchors = [...set.anchors];
      await tx.query(
        `DELETE j FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
          WHERE j.product_set_id = ? AND s.gym_id = ? AND s.anchor_plan_snapshot_id IN (${placeholders(anchors.length)})`,
        [draftId, gymId, ...anchors]);
    }
    if (set.lineRows.size > 0) {
      const rowsToDrop = [...set.lineRows];
      await tx.query(
        `DELETE FROM product_set_periodical_snapshots
          WHERE product_set_id = ? AND product_periodical_snapshot_id IN (${placeholders(rowsToDrop.length)})`,
        [draftId, ...rowsToDrop]);
    }
    // The version's first plan dates it, as on every other version (`retireProjected()`).
    await tx.query('UPDATE product_sets SET membership_plan_id = ?, ends_at = ? WHERE id = ?',
      [first?.membershipPlanId ?? null, primaryMoved ? (first?.endsAt ?? null) : set.endsAt, draftId]);
    remaining.push({ draftId, continues: first?.anchor ?? null });
    result.remainingProductSetIds[set.id] = draftId;
  }

  // The departing member's new version: their own set (if any) plus what moves.
  const { rows: own } = await tx.query<any>(
    `SELECT id, membership_plan_id, starts_at, ends_at FROM product_sets
      WHERE gym_id = ? AND owner_member_id = ? AND status = 'active' FOR UPDATE`, [gymId, me]);
  const ownSet = own[0] ?? null;
  const ownLinks = ownSet ? await planLinks(tx, gymId, Number(ownSet.id)) : [];
  const ownFirst = ownLinks.find((l) => !l.entitlementOnly) ?? null;
  const movedBillable = [...movingLinks.values()].flat().filter((l) => !l.entitlementOnly);
  const primary = ownFirst ?? movedBillable[0] ?? null;
  const primaryIsMoved = ownFirst == null && primary != null;
  const myDraft = refuseDraft(await createDraft(tx, {
    gymId, ownerMemberId: me, membershipPlanId: primary?.membershipPlanId ?? null,
    startsAt: ownSet ? (dateOnly(ownSet.starts_at) as string) : (primary?.startsAt ?? today),
    actor: { name: input.actor }, purchase: false,
  }), purpose);
  if (ownSet) await cloneConfiguration(tx, gymId, Number(ownSet.id), myDraft);
  await tx.query('UPDATE product_sets SET membership_plan_id = ?, ends_at = ? WHERE id = ?',
    [primary?.membershipPlanId ?? null, primaryIsMoved ? primary!.endsAt : (ownSet ? dateOnly(ownSet.ends_at) : null), myDraft]);
  result.departingProductSetId = myDraft;

  // The moving rows change payer in place: the departing member, on schedules of their own that keep
  // every billing date.
  const scheduleMap = new Map<number, number>();
  for (const oldId of oldSchedules) scheduleMap.set(oldId, await mirrorSchedule(tx, gymId, me, myDraft, oldId));
  for (const [oldId, newId] of scheduleMap) {
    if (movingSnapshotIds.length > 0) {
      await tx.query(
        `UPDATE plan_snapshots SET schedule_id = ? WHERE gym_id = ? AND schedule_id = ? AND id IN (${placeholders(movingSnapshotIds.length)})`,
        [newId, gymId, oldId, ...movingSnapshotIds]);
      await tx.query(
        `UPDATE plan_periodical_snapshots SET schedule_id = ?
          WHERE gym_id = ? AND schedule_id = ? AND plan_snapshot_id IN (${placeholders(movingSnapshotIds.length)})`,
        [newId, gymId, oldId, ...movingSnapshotIds]);
    }
    if (movingLineRows.length > 0) {
      await tx.query(
        `UPDATE product_periodical_snapshots SET schedule_id = ? WHERE gym_id = ? AND schedule_id = ? AND id IN (${placeholders(movingLineRows.length)})`,
        [newId, gymId, oldId, ...movingLineRows]);
    }
  }
  if (movingSnapshotIds.length > 0) {
    // The plan covers one member alone: on a removal that member is its new payer (its beneficiary);
    // on a join the new payer is the destination owner, who is not.
    await tx.query(
      `UPDATE plan_snapshots s SET s.member_id = ?, s.owner_is_beneficiary = EXISTS (
          SELECT 1 FROM plan_snapshot_beneficiaries b WHERE b.plan_snapshot_id = s.id AND b.member_id = ?)
        WHERE s.gym_id = ? AND s.id IN (${placeholders(movingSnapshotIds.length)})`,
      [me, me, gymId, ...movingSnapshotIds]);
    await tx.query(
      `UPDATE plan_snapshot_beneficiaries SET is_owner = (member_id = ?)
        WHERE gym_id = ? AND plan_snapshot_id IN (${placeholders(movingSnapshotIds.length)})`,
      [me, gymId, ...movingSnapshotIds]);
  }
  if (movingLineRows.length > 0) {
    await tx.query(
      `UPDATE product_periodical_snapshots SET member_id = ? WHERE gym_id = ? AND id IN (${placeholders(movingLineRows.length)})`,
      [me, gymId, ...movingLineRows]);
  }

  // Linked, never copied: the latest version of each plan and each line, in the source's order. A
  // plan carried for entitlement only follows its new payer through `linkCancellingPlans()`.
  for (const link of movedBillable) await linkPlanSnapshotToProductSet(tx, gymId, link.snapshotId, myDraft);
  for (const set of sources.values()) {
    if (set.lineRows.size === 0) continue;
    const rowsToLink = [...set.lineRows];
    await tx.query(
      `INSERT IGNORE INTO product_set_periodical_snapshots (product_set_id, product_periodical_snapshot_id)
       SELECT ?, lnk.product_periodical_snapshot_id FROM product_set_periodical_snapshots lnk
        WHERE lnk.product_set_id = ? AND lnk.product_periodical_snapshot_id IN (${placeholders(rowsToLink.length)})
        ORDER BY lnk.id`,
      [myDraft, set.id, ...rowsToLink]);
    // The Product Promotions applied to a moving line go with it.
    await copyProductApplications(tx, gymId, set.id, myDraft);
  }

  // The departing member's set first, so the moved plans are already theirs when each source set's
  // successor supersedes the version that held them.
  refuseActivation(await activateWithEvents(tx, {
    gymId, productSetId: myDraft, today, actor: input.actor,
    continuesAssignmentId: primaryIsMoved ? primary!.anchor : undefined,
  }));
  for (const r of remaining) {
    refuseActivation(await activateWithEvents(tx, {
      gymId, productSetId: r.draftId, today, actor: input.actor,
      continuesAssignmentId: r.continues ?? undefined, project: r.continues != null,
    }));
  }
  return result;
}
