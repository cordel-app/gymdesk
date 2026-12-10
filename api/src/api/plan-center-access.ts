import { db } from '../infra/db';
import { assignmentCoversMemberSql, entitlingAssignmentSql, isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { PENDING_IMMEDIATE_CANCELLATION_STATUS } from '../domain/assignmentStatus';
import { registerBookingAccessHook } from './bookings';
import { soleActiveCenterId } from '../infra/centerContext';
import { isOnlineMember } from '../domain/memberLocation';
import {
  centerAllowed, isPlanCenterAccessMode, lostCenterIds, resolveCenterAccess, type PlanCenterAccessInput, type PlanCenterAccessMode,
} from '../domain/planCenterAccess';
import {
  buildLocationOptions, locationScopeFromAccess, type LocationOptions, type LocationScope,
} from '../domain/memberLocationScope';
import { describePlanAccess, type PlanAccessBeneficiary, type PlanAccessEntry } from '../domain/planAccessBenefit';

/**
 * Booking-time center validation: if the member's active Membership Plan has
 * `membership_plan_centers` rows, the booking's center must be one of them.
 *
 * Lived in `plan-allowances.ts` until #635 stage 4 retired Included Services
 * (migration 177). It was never part of that concept — a plan's centers are
 * where it may be used, not what it includes — so the check moved here
 * unchanged rather than disappearing with `plan_allowances`.
 */
type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** #3358 stage 3: read the Member's plans as they will be once the Draft `afterDraftSetId` commits. */
export interface AfterDraftOptions { afterDraftSetId?: number }

/**
 * The live plans that cover a Member (as owner or covered Member, #374/#2125)
 * and the Member's default center when a plan needs it. The one read behind
 * both the booking hook and #2422's effective-access display, so they cannot
 * disagree.
 */
export async function loadMemberCenterAccessInputs(
  tx: Queryable,
  gymId: string,
  memberId: string | number,
  opts: AfterDraftOptions = {},
): Promise<{ plans: PlanCenterAccessInput[]; defaultCenterId: number | null }> {
  // #3358 stage 3: "after the Draft" — a plan marked to be cancelled immediately stops entitling at
  // the commit, and a plan the Draft adds (its own `in_cart` snapshot) starts.
  const excludeNow = opts.afterDraftSetId != null
    ? ` AND pa.status <> '${PENDING_IMMEDIATE_CANCELLATION_STATUS}'` : '';
  const added = opts.afterDraftSetId != null
    ? ` UNION SELECT pa.membership_plan_id, mp.center_access_mode, mp.online_access FROM plan_snapshots pa
          JOIN product_set_plan_snapshots psj ON psj.plan_snapshot_id = pa.id
          JOIN membership_plans mp ON mp.id = pa.membership_plan_id
         WHERE psj.product_set_id = ? AND pa.gym_id = ? AND pa.status = 'in_cart'
           AND ${assignmentCoversMemberSql('pa')}` : '';
  const { rows: memberships } = await tx.query(
    `SELECT DISTINCT pa.membership_plan_id, mp.center_access_mode, mp.online_access FROM plan_snapshots pa
     JOIN membership_plans mp ON mp.id = pa.membership_plan_id
     WHERE pa.gym_id = ? AND ${entitlingAssignmentSql('pa')}${excludeNow}
       AND ${assignmentCoversMemberSql('pa')}${added}`,
    opts.afterDraftSetId != null
      ? [gymId, memberId, opts.afterDraftSetId, gymId, memberId]
      : [gymId, memberId],
  );
  if (memberships.length === 0) return { plans: [], defaultCenterId: null };

  const planIds = memberships.map((m: { membership_plan_id: number }) => m.membership_plan_id);
  const marks = planIds.map(() => '?').join(',');
  const { rows: centerRows } = await tx.query(
    `SELECT membership_plan_id, center_id FROM membership_plan_centers
      WHERE gym_id = ? AND membership_plan_id IN (${marks})`,
    [gymId, ...planIds],
  );
  const plans: PlanCenterAccessInput[] = memberships.map((m: { membership_plan_id: number; center_access_mode: string; online_access: number }) => ({
    online: Number(m.online_access) === 1,
    mode: (isPlanCenterAccessMode(m.center_access_mode) ? m.center_access_mode : 'specific_centers') as PlanCenterAccessMode,
    centerIds: centerRows
      .filter((r: { membership_plan_id: number }) => r.membership_plan_id === m.membership_plan_id)
      .map((r: { center_id: number }) => r.center_id),
  }));

  // The Member's default center, read only when a plan needs it — never an arbitrary center.
  const defaultCenterId = plans.some((p) => p.mode === 'member_default_center')
    ? await memberDefaultCenterId(tx, gymId, memberId) : null;
  return { plans, defaultCenterId };
}

/**
 * #4219 — `loadMemberCenterAccessInputs()` for every live Member of a gym at once,
 * for a read that needs everybody's access (the Organization dashboard). Same
 * plans (the current, entitling snapshots covering the Member), same plan centers
 * and the same default-center rule as `memberDefaultCenterId()`, in four queries
 * instead of two per Member. A Member with no live plan is absent from the map.
 */
export async function loadCenterAccessInputsForGym(
  tx: Queryable,
  gymId: string,
): Promise<Map<number, { plans: PlanCenterAccessInput[]; defaultCenterId: number | null }>> {
  const out = new Map<number, { plans: PlanCenterAccessInput[]; defaultCenterId: number | null }>();
  const { rows: memberships } = await tx.query(
    `SELECT DISTINCT m.id AS member_id, pa.membership_plan_id, mp.center_access_mode, mp.online_access
       FROM members m
       JOIN plan_snapshots pa ON pa.gym_id = m.gym_id
       JOIN membership_plans mp ON mp.id = pa.membership_plan_id
      WHERE m.gym_id = ? AND m.deleted_at IS NULL
        AND ${entitlingAssignmentSql('pa')}
        AND ${assignmentCoversMemberSql('pa', 'm.id')}`,
    [gymId],
  );
  if (memberships.length === 0) return out;

  const planIds = [...new Set(memberships.map((m: { membership_plan_id: number }) => Number(m.membership_plan_id)))];
  const marks = planIds.map(() => '?').join(',');
  const { rows: centerRows } = await tx.query(
    `SELECT membership_plan_id, center_id FROM membership_plan_centers
      WHERE gym_id = ? AND membership_plan_id IN (${marks})`,
    [gymId, ...planIds],
  );
  const centersOf = new Map<number, number[]>();
  for (const r of centerRows as { membership_plan_id: number; center_id: number }[]) {
    const list = centersOf.get(Number(r.membership_plan_id)) ?? [];
    list.push(Number(r.center_id));
    centersOf.set(Number(r.membership_plan_id), list);
  }

  for (const m of memberships as { member_id: number; membership_plan_id: number; center_access_mode: string; online_access: number }[]) {
    const entry = out.get(Number(m.member_id)) ?? { plans: [], defaultCenterId: null };
    entry.plans.push({
      online: Number(m.online_access) === 1,
      mode: (isPlanCenterAccessMode(m.center_access_mode) ? m.center_access_mode : 'specific_centers') as PlanCenterAccessMode,
      centerIds: centersOf.get(Number(m.membership_plan_id)) ?? [],
    });
    out.set(Number(m.member_id), entry);
  }

  // The default center, only for the Members a plan needs it for (memberDefaultCenterId()'s rule).
  const needDefault = [...out.entries()].filter(([, v]) => v.plans.some((p) => p.mode === 'member_default_center')).map(([id]) => id);
  if (needDefault.length > 0) {
    const dm = needDefault.map(() => '?').join(',');
    const { rows: centerLinks } = await tx.query(
      `SELECT member_id, center_id, is_default FROM member_centers
        WHERE gym_id = ? AND deleted_at IS NULL AND member_id IN (${dm})`,
      [gymId, ...needDefault],
    );
    const { rows: members } = await tx.query(
      `SELECT id, location_type FROM members WHERE gym_id = ? AND id IN (${dm})`,
      [gymId, ...needDefault],
    );
    const sole = await soleActiveCenterId(gymId);
    for (const id of needDefault) {
      const links = (centerLinks as { member_id: number; center_id: number; is_default: number }[])
        .filter((r) => Number(r.member_id) === id);
      const def = links.find((r) => Number(r.is_default) === 1);
      const member = (members as { id: number; location_type: string | null }[]).find((r) => Number(r.id) === id);
      out.get(id)!.defaultCenterId = def
        ? Number(def.center_id)
        : links.length > 0 || isOnlineMember(member) ? null : sole;
    }
  }
  return out;
}

/**
 * A Member's default center: their `is_default` row, else the gym's sole active center
 * when they hold no center at all and are not an Online Member (#3832), else none.
 */
export async function memberDefaultCenterId(
  tx: Queryable, gymId: string, memberId: string | number,
): Promise<number | null> {
  const { rows: def } = await tx.query(
    `SELECT center_id FROM member_centers
      WHERE gym_id = ? AND member_id = ? AND is_default = 1 AND deleted_at IS NULL LIMIT 1`,
    [gymId, memberId],
  );
  if (def.length > 0) return def[0].center_id;
  const { rows: any } = await tx.query(
    'SELECT 1 FROM member_centers WHERE gym_id = ? AND member_id = ? AND deleted_at IS NULL LIMIT 1',
    [gymId, memberId],
  );
  if (any.length > 0) return null;
  // #3832: an Online Member has no Default Center, implied or not.
  const { rows: member } = await tx.query(
    'SELECT location_type FROM members WHERE gym_id = ? AND id = ? LIMIT 1',
    [gymId, memberId],
  );
  return isOnlineMember(member[0]) ? null : soleActiveCenterId(gymId);
}

/**
 * #2802 — the access one Membership Plan grants each of an assignment's beneficiaries, for
 * the Assigned Plan card. Read from the plan's own access configuration (the booking gate's
 * source); nothing is stored and no access is decided here.
 */
export async function loadPlanAccessEntries(
  gymId: string,
  membershipPlanId: number | null,
  beneficiaries: { member_id: number; name: string | null }[],
): Promise<PlanAccessEntry[]> {
  if (membershipPlanId == null || beneficiaries.length === 0) return [];
  const { rows: planRows } = await db.query(
    'SELECT center_access_mode, online_access FROM membership_plans WHERE id = ? AND gym_id = ?',
    [membershipPlanId, gymId],
  );
  if (planRows.length === 0) return [];
  const mode = (isPlanCenterAccessMode(planRows[0].center_access_mode)
    ? planRows[0].center_access_mode : 'specific_centers') as PlanCenterAccessMode;
  const { rows: planCenters } = await db.query(
    'SELECT center_id FROM membership_plan_centers WHERE gym_id = ? AND membership_plan_id = ?',
    [gymId, membershipPlanId],
  );
  const plan: PlanCenterAccessInput = {
    mode, online: Number(planRows[0].online_access) === 1,
    centerIds: planCenters.map((r: { center_id: number }) => Number(r.center_id)),
  };
  const withDefaults: PlanAccessBeneficiary[] = [];
  for (const b of beneficiaries) {
    withDefaults.push({
      member_id: Number(b.member_id), name: b.name ?? null,
      defaultCenterId: mode === 'member_default_center' ? await memberDefaultCenterId(db, gymId, b.member_id) : null,
    });
  }
  const { rows: centers } = await db.query(
    "SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active'", [gymId],
  );
  const names = new Map<number, string>(centers.map((c: { id: number; name: string }) => [Number(c.id), String(c.name)]));
  return describePlanAccess(plan, names, withDefaults);
}

/**
 * #3926: the locations a Member's Calendar and My Bookings may show — what their current
 * plans grant (`locationScopeFromAccess()`), `null` with no current plan (no restriction).
 */
export async function memberLocationScope(
  tx: Queryable,
  gymId: string,
  memberId: string | number,
): Promise<LocationScope> {
  const { plans, defaultCenterId } = await loadMemberCenterAccessInputs(tx, gymId, memberId);
  return locationScopeFromAccess(plans.length > 0, resolveCenterAccess(plans, defaultCenterId));
}

/** #3926: the location filter's options and its starting value, for `GET /me/locations`. */
export async function memberLocationOptions(
  gymId: string,
  memberId: string | number,
): Promise<LocationOptions> {
  const scope = await memberLocationScope(db, gymId, memberId);
  const { rows: centers } = await db.query<{ id: number; name: string }>(
    "SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active'",
    [gymId],
  );
  const { rows: member } = await db.query(
    'SELECT location_type FROM members WHERE gym_id = ? AND id = ? LIMIT 1', [gymId, memberId],
  );
  const memberIsOnline = isOnlineMember(member[0]);
  // The Member's own Default Center (their `is_default` row, else the gym's sole active center).
  const defaultCenterId = memberIsOnline ? null : await memberDefaultCenterId(db, gymId, memberId);
  // An unrestricted Member is offered Online only where the gym runs Online events at all.
  let onlineOffered = false;
  if (scope == null) {
    const { rows } = await db.query(
      `SELECT 1 FROM calendar_events WHERE gym_id = ? AND deleted_at IS NULL AND location_type = 'online' LIMIT 1`,
      [gymId],
    );
    onlineOffered = rows.length > 0;
  }
  return buildLocationOptions({
    scope, activeCenters: centers, onlineOffered, memberIsOnline, memberDefaultCenterId: defaultCenterId,
  });
}

export interface MemberEffectiveCenterAccess {
  /** Every physical center, current and future; no centers are listed. */
  all: boolean;
  online: boolean;
  /** Present when a plan grants "Only Member Default Center". `center` is null without a default. */
  default_center: { granted: true; center: { id: number; name: string } | null } | null;
  /** Union of the explicitly selected centers of Specific Centers plans. */
  specific_centers: { id: number; name: string }[];
}

/** #2422: what the Member can actually access, derived on every read. */
export async function memberEffectiveCenterAccess(
  gymId: string,
  memberId: string | number,
): Promise<MemberEffectiveCenterAccess> {
  const { plans, defaultCenterId } = await loadMemberCenterAccessInputs(db, gymId, memberId);
  const access = resolveCenterAccess(plans, defaultCenterId);
  if (access.all) return { all: true, online: access.online, default_center: null, specific_centers: [] };

  const lookup = async (ids: number[]) => {
    if (ids.length === 0) return [] as { id: number; name: string }[];
    const { rows } = await db.query(
      `SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active'
        AND id IN (${ids.map(() => '?').join(',')}) ORDER BY name`,
      [gymId, ...ids],
    );
    return rows as { id: number; name: string }[];
  };
  const specificIds = [...new Set(
    plans.filter((p) => p.mode === 'specific_centers').flatMap((p) => p.centerIds.map(Number)),
  )];
  let defaultCenter: { id: number; name: string } | null = null;
  const hasDefaultMode = plans.some((p) => p.mode === 'member_default_center');
  if (hasDefaultMode && defaultCenterId != null) defaultCenter = (await lookup([Number(defaultCenterId)]))[0] ?? null;
  return {
    all: false,
    online: access.online,
    default_center: hasDefaultMode ? { granted: true, center: defaultCenter } : null,
    specific_centers: await lookup(specificIds),
  };
}

registerBookingAccessHook(async (tx, gymId, memberId, _activityTypeId, centerId, opts) => {
  if (!centerId) return;
  // #481: staff override bypasses center coverage the same way `force` already
  // bypasses the capacity check.
  if (opts?.overrideAccess) return;

  const { plans, defaultCenterId } = await loadMemberCenterAccessInputs(tx, gymId, memberId);
  if (plans.length === 0) return; // No membership — other guards handle

  if (!centerAllowed(resolveCenterAccess(plans, defaultCenterId), centerId)) {
    throw Object.assign(
      new Error('Your membership plan does not cover this center.'),
      { status: 403, code: 'center_not_covered' },
    );
  }
});

/**
 * #2381: the centers a Member may pick as their Default Center — the same
 * coverage the booking hook above enforces, read for a form. A Member with no
 * active plan, or with a plan that lists no centers (covers every center), may
 * pick any active center of the gym; otherwise the union of the plans' centers.
 */
export async function centersAvailableToMember(
  gymId: string,
  memberId: string | number,
): Promise<{ id: number; name: string }[]> {
  const { rows: memberships } = await db.query<{ membership_plan_id: number }>(
    `SELECT DISTINCT pa.membership_plan_id FROM plan_snapshots pa
     WHERE pa.gym_id = ? AND ${entitlingAssignmentSql('pa')}
       AND (pa.member_id = ? OR ${assignmentCoversMemberSql('pa')})`,
    [gymId, memberId, memberId],
  );
  const planIds = memberships.map((m) => m.membership_plan_id);
  if (planIds.length > 0) {
    const marks = planIds.map(() => '?').join(',');
    const { rows: restricted } = await db.query(
      `SELECT DISTINCT mp.id FROM membership_plans mp
        WHERE mp.gym_id = ? AND mp.id IN (${marks})
          AND (EXISTS (SELECT 1 FROM membership_plan_centers mpc
                        WHERE mpc.membership_plan_id = mp.id AND mpc.gym_id = mp.gym_id)
               OR mp.center_access_mode = 'online'
               OR (mp.center_access_mode = 'specific_centers' AND mp.online_access = 1))`,
      [gymId, ...planIds],
    );
    if (restricted.length === planIds.length) {
      const { rows } = await db.query<{ id: number; name: string }>(
        `SELECT DISTINCT c.id, c.name FROM centers c
          JOIN membership_plan_centers mpc ON mpc.center_id = c.id AND mpc.gym_id = c.gym_id
         WHERE c.gym_id = ? AND c.deleted_at IS NULL AND c.status = 'active'
           AND mpc.membership_plan_id IN (${marks})
         ORDER BY c.name`,
        [gymId, ...planIds],
      );
      return rows;
    }
  }
  const { rows } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active' ORDER BY name`,
    [gymId],
  );
  return rows;
}

export interface CenterAccessWarning {
  member_id: number;
  member_name: string | null;
  centers: { id: number; name: string }[];
}

/**
 * #3358 stage 3 — the Save & Pay access warning: for each Member a plan the Draft cancels today
 * covers, the physical centers they use now and will not once the whole Draft commits (another
 * live plan, or one the Draft adds, still granting a center keeps it). Read-only, derived on every
 * read through the booking gate's own loader and resolver; nothing is stored.
 */
export async function centerAccessWarnings(
  gymId: string,
  ownerMemberId: number,
  draftSetId: number,
): Promise<CenterAccessWarning[]> {
  const { rows: affected } = await db.query<{ member_id: number; name: string | null }>(
    `SELECT DISTINCT pab.member_id, m.name FROM plan_snapshots pa
       JOIN plan_snapshot_beneficiaries pab ON pab.plan_snapshot_id = pa.id AND pab.gym_id = pa.gym_id
       JOIN members m ON m.id = pab.member_id AND m.gym_id = pab.gym_id
      WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.status = '${PENDING_IMMEDIATE_CANCELLATION_STATUS}'
        AND ${isCurrentAssignmentSnapshotSql('pa')}
      ORDER BY pab.member_id`,
    [gymId, ownerMemberId],
  );
  if (affected.length === 0) return [];
  const { rows: centers } = await db.query<{ id: number; name: string }>(
    "SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active' ORDER BY name",
    [gymId],
  );
  const activeIds = centers.map((c) => Number(c.id));
  const warnings: CenterAccessWarning[] = [];
  for (const m of affected) {
    const now = await loadMemberCenterAccessInputs(db, gymId, m.member_id);
    const later = await loadMemberCenterAccessInputs(db, gymId, m.member_id, { afterDraftSetId: draftSetId });
    const lost = new Set(lostCenterIds(
      resolveCenterAccess(now.plans, now.defaultCenterId),
      resolveCenterAccess(later.plans, later.defaultCenterId),
      activeIds, now.plans.length > 0,
    ));
    if (lost.size === 0) continue;
    warnings.push({
      member_id: Number(m.member_id), member_name: m.name ?? null,
      centers: centers.filter((c) => lost.has(Number(c.id))).map((c) => ({ id: Number(c.id), name: String(c.name) })),
    });
  }
  return warnings;
}
