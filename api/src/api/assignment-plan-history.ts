// #4479 — Plan History: the earlier versions of one Membership Plan assignment, for the bottom of
// its expanded card. An assignment is the plan snapshots sharing one `anchor_plan_snapshot_id`
// (`domain/planAssignments.ts`); each Product Set version that ran links the snapshot it ran with.
// The history is every such snapshot **except the current one** (`currentAssignmentSnapshotSql()`,
// the one place that says which snapshot is the assignment now), read as it was saved.
//
// Three choices are the rule rather than the implementation:
//
//  - **Only versions that ran.** A snapshot counts when a Product Set that reached Active links it
//    (`active` or `superseded`). A Draft (`in_cart`) or Pending Payment set is a proposed change
//    nobody committed, and a `cancelled` set is one that was never paid, so neither is history.
//  - **A version's dates are its Product Sets'.** It started when the first set linking it was
//    activated and ended when the last one was superseded; the list is newest end first.
//  - **Every value is the snapshot's.** The configuration is `loadPlanSnapshotConfiguration()` of
//    that snapshot, its beneficiaries are that snapshot's `plan_snapshot_beneficiaries`, its
//    Promotions are the applications that snapshot holds, and its plan name is the one it froze.
//    Nothing is read from the current version, so a later edit never rewrites the history.
//
// Read-only: nothing here writes, prices a future cycle or offers a lifecycle action.

import { db } from '../infra/db';
import { currentAssignmentSnapshotSql } from '../domain/planAssignments';
import { planNameSql } from '../domain/planDisplayName';
import { loadPlanSnapshotConfiguration, type AssignedPlanSnapshot } from './assigned-plan-snapshot';
import { fetchPlanSnapshotPromotions } from './membership-promotions';
import { localizeSnapshotPlanNames } from './plan-snapshot-names';

/** Product Set statuses whose linked snapshot was the assignment's running configuration. */
const RAN_SET_STATUSES = ['active', 'superseded'] as const;

export interface PlanHistoryMember {
  member_id: number;
  name: string;
  email: string | null;
  is_owner: boolean;
  fee_direct_adjustment_action: string | null;
  fee_direct_adjustment_value: number | null;
}

export interface PlanHistoryEntry {
  plan_snapshot_id: number;
  /** The latest Product Set version that ran with this snapshot. */
  product_set_id: number;
  membership_plan_id: number | null;
  plan_name: string | null;
  /** The snapshot's own stored status (`superseded` for a version an edit replaced). */
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  closed_at: string | null;
  purchased_at: string | null;
  discount_reason: string | null;
  membership_fee_scope: string | null;
  member_limit: string | null;
  /** When the version took effect and when it stopped: its Product Sets' activation and supersession. */
  valid_from: string | null;
  valid_until: string | null;
  members: PlanHistoryMember[];
  snapshot: AssignedPlanSnapshot;
  promotions: unknown[];
}

const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

function dateOnly(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function instant(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return String(v);
}

/** The historical versions of assignment `assignmentId` (its anchor), newest end first; `[]` when none. */
export async function loadAssignmentPlanHistory(gymId: string, assignmentId: number): Promise<PlanHistoryEntry[]> {
  const { rows } = await db.query<any>(
    `SELECT s.id AS plan_snapshot_id, s.membership_plan_id, s.status, s.starts_at, s.ends_at, s.closed_at,
            s.purchased_at, s.discount_reason, s.membership_fee_scope, s.member_limit,
            ${planNameSql('mp')} AS plan_name,
            MIN(ps.activated_at) AS valid_from, MAX(ps.superseded_at) AS valid_until, MAX(ps.id) AS product_set_id
       FROM plan_snapshots s
       JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = s.id
       JOIN product_sets ps ON ps.id = j.product_set_id AND ps.gym_id = s.gym_id
       LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id AND mp.gym_id = s.gym_id
      WHERE s.gym_id = ? AND s.anchor_plan_snapshot_id = ?
        AND ps.status IN (${RAN_SET_STATUSES.map((st) => `'${st}'`).join(', ')})
        AND s.id <> COALESCE(${currentAssignmentSnapshotSql('?', '?')}, 0)
      GROUP BY s.id
      ORDER BY valid_until IS NULL, valid_until DESC, s.id DESC`,
    [gymId, assignmentId, assignmentId, gymId],
  );
  if (rows.length === 0) return [];
  const named = await localizeSnapshotPlanNames(rows as any[], { snapshotKey: 'plan_snapshot_id' });
  const snapshotIds = named.map((r: any) => Number(r.plan_snapshot_id));

  const { rows: memberRows } = await db.query<any>(
    `SELECT b.plan_snapshot_id, b.member_id, b.is_owner, m.name, m.email,
            b.fee_direct_adjustment_action, b.fee_direct_adjustment_value
       FROM plan_snapshot_beneficiaries b
       JOIN members m ON m.id = b.member_id AND m.gym_id = b.gym_id
      WHERE b.gym_id = ? AND b.plan_snapshot_id IN (${marks(snapshotIds.length)})
      ORDER BY b.is_owner DESC, m.name ASC`,
    [gymId, ...snapshotIds],
  );
  const membersBySnapshot = new Map<number, PlanHistoryMember[]>();
  for (const r of memberRows) {
    const list = membersBySnapshot.get(Number(r.plan_snapshot_id)) ?? [];
    list.push({
      member_id: Number(r.member_id),
      name: r.name,
      email: r.email ?? null,
      is_owner: Number(r.is_owner) === 1,
      fee_direct_adjustment_action: r.fee_direct_adjustment_action ?? null,
      fee_direct_adjustment_value: r.fee_direct_adjustment_value != null ? Number(r.fee_direct_adjustment_value) : null,
    });
    membersBySnapshot.set(Number(r.plan_snapshot_id), list);
  }

  // One configuration and one Promotion read per version: an assignment's history is a handful of
  // versions, and both loaders are the very ones the current card reads its snapshot through.
  const [snapshots, promotions] = await Promise.all([
    Promise.all(snapshotIds.map((id) => loadPlanSnapshotConfiguration(gymId, id))),
    Promise.all(snapshotIds.map((id) => fetchPlanSnapshotPromotions(gymId, id))),
  ]);

  return named.map((r: any, i: number) => ({
    plan_snapshot_id: Number(r.plan_snapshot_id),
    product_set_id: Number(r.product_set_id),
    membership_plan_id: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
    plan_name: r.plan_name ?? null,
    status: r.status,
    starts_at: dateOnly(r.starts_at),
    ends_at: dateOnly(r.ends_at),
    closed_at: instant(r.closed_at),
    purchased_at: instant(r.purchased_at),
    discount_reason: r.discount_reason ?? null,
    membership_fee_scope: r.membership_fee_scope ?? null,
    member_limit: r.member_limit ?? null,
    valid_from: instant(r.valid_from),
    valid_until: instant(r.valid_until),
    members: membersBySnapshot.get(Number(r.plan_snapshot_id)) ?? [],
    snapshot: snapshots[i],
    promotions: promotions[i],
  }));
}
