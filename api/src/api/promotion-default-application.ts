// #4331 — the SQL half of "Apply by default" (`domain/promotionDefaultApplication.ts`
// decides compatibility; this reads who to compare against).

import type { Tx } from '../infra/db';
import {
  defaultApplicationConflicts,
  type DefaultCandidate,
  type OtherDefault,
  type PlanDefaultConflict,
} from '../domain/promotionDefaultApplication';
import { planNameSql } from '../domain/planDisplayName';
import { PROMOTION_ORDER_SQL } from './promotion-display-order';

type Exec = Pick<Tx, 'query'>;

/**
 * The conflicts the candidate would have as a default of each of `planIds`: the
 * other *active* Membership Plan Promotions configured to apply by default for
 * that Plan that do not stack with it. With `lock`, the Plans' rows are taken
 * `FOR UPDATE` first (ascending id, every writer in the same order), so two
 * concurrent writes of defaults for one Plan are judged one after the other.
 */
export async function findDefaultConflicts(
  exec: Exec, gymId: string, candidate: DefaultCandidate, planIds: readonly number[], opts: { lock?: boolean } = {},
): Promise<PlanDefaultConflict[]> {
  const ids = [...new Set(planIds)].sort((a, b) => a - b);
  if (ids.length === 0) return [];
  const marks = ids.map(() => '?').join(',');
  const { rows: plans } = await exec.query<{ id: number; name: string }>(
    `SELECT mp.id, ${planNameSql('mp')} AS name FROM membership_plans mp WHERE mp.gym_id = ? AND mp.id IN (${marks}) ORDER BY mp.id ASC${opts.lock ? ' FOR UPDATE' : ''}`,
    [gymId, ...ids],
  );
  const { rows } = await exec.query<OtherDefault & { membership_plan_id: number; stackable: any }>(
    `SELECT p.id, p.name, p.stackable, p.image_url, p.image_thumbnail_url, pmp.membership_plan_id
       FROM promotion_membership_plans pmp
       JOIN promotions p ON p.id = pmp.promotion_id AND p.gym_id = pmp.gym_id
      WHERE pmp.gym_id = ? AND pmp.apply_by_default = 1 AND pmp.membership_plan_id IN (${marks})
        AND pmp.promotion_id <> ? AND p.lifecycle_status = 'active' AND p.applies_to = 'membership_plan'
      ORDER BY ${PROMOTION_ORDER_SQL('p')}`,
    [gymId, ...ids, candidate.id],
  );
  const conflicts: PlanDefaultConflict[] = [];
  for (const plan of plans) {
    const others = rows
      .filter((r) => Number(r.membership_plan_id) === Number(plan.id))
      .map((r) => ({ ...r, id: Number(r.id), stackable: !!Number(r.stackable) }));
    const hit = defaultApplicationConflicts(candidate, others);
    if (hit.length === 0) continue;
    conflicts.push({
      membership_plan_id: Number(plan.id),
      plan_name: plan.name,
      promotions: hit.map((h) => ({
        id: h.id, name: h.name, image_url: h.image_url ?? null, image_thumbnail_url: h.image_thumbnail_url ?? null,
      })),
    });
  }
  return conflicts;
}

/** The Plans a Promotion is configured to apply by default for. */
export async function defaultPlanIdsOf(exec: Exec, gymId: string, promotionId: number): Promise<number[]> {
  const { rows } = await exec.query<{ membership_plan_id: number }>(
    'SELECT membership_plan_id FROM promotion_membership_plans WHERE promotion_id = ? AND gym_id = ? AND apply_by_default = 1',
    [promotionId, gymId],
  );
  return rows.map((r) => Number(r.membership_plan_id));
}

