import { describe, it, expect } from 'vitest';
import { addedCartPlans, addedPlanPromotionNames, canConfigureInCartPlan, addedPlanRemovePath, pendingPaymentPlanSets, planImmediateCancellationAction, planReactivationAction, visiblePlans } from '../app/[locale]/members/membershipPlansView';

const plan = (id: number, status: string, is_live = true, membership_plan_id = id, edits_assignment_id: number | null = null) =>
  ({ id, status, is_live, membership_plan_id, edits_assignment_id } as any);

describe('#1538 visiblePlans — one version of the plan at a time', () => {
  it('shows the Active plan and the in-progress list when nothing is being edited', () => {
    const v = visiblePlans([plan(1, 'active')]);
    expect(v.rows.map((r) => r.id)).toEqual([1]);
    expect(v.heading).toBe('active');
    expect(v.showInFlightList).toBe(true);
  });

  it('a Draft replaces the Active snapshot in the view, never both', () => {
    const v = visiblePlans([plan(1, 'active', true, 7), plan(2, 'in_cart', true, 7, 1)]);
    expect(v.rows.map((r) => r.id)).toEqual([2]);
    expect(v.heading).toBe('draft');
    expect(v.showInFlightList).toBe(false);
  });

  it('a Pending Payment version also replaces it, and is not listed twice', () => {
    const v = visiblePlans([plan(1, 'active', true, 7), plan(3, 'pending_payment', true, 7, 1)]);
    expect(v.rows.map((r) => r.id)).toEqual([3]);
    expect(v.showInFlightList).toBe(false);
    // #2742: awaiting payment is listed in the Active category, labelled by its badge.
    expect(v.heading).toBe('active');
  });

  it('#2742: a Draft beside a Pending Payment version still takes the view out of Active', () => {
    expect(visiblePlans([plan(2, 'in_cart'), plan(3, 'pending_payment')]).heading).toBe('draft');
  });

  it('with no plan the empty state is untouched', () => {
    const v = visiblePlans([]);
    expect(v.rows).toEqual([]);
    expect(v.heading).toBe('active');
  });

  it('past plans never enter the first table', () => {
    const v = visiblePlans([plan(1, 'cancelled', false)]);
    expect(v.rows).toEqual([]);
  });
});

describe('#3119 an In Cart plan is listed beside the running plans', () => {
  it('keeps a running plan of another Membership Plan, replaces only its own re-frozen version', () => {
    const v = visiblePlans([plan(1, 'active', true, 7), plan(2, 'active', true, 8), plan(3, 'in_cart', true, 9), plan(4, 'in_cart', true, 7, 1)]);
    expect(v.rows.map((r: any) => r.id)).toEqual([2, 3, 4]);
    expect(v.heading).toBe('draft');
  });
});

describe('#4401 another instance of the same Membership Plan replaces nothing', () => {
  it('keeps the active plan listed beside a newly added In Cart instance of the same plan', () => {
    const v = visiblePlans([plan(1, 'active', true, 7), plan(2, 'in_cart', true, 7)]);
    expect(v.rows.map((r: any) => r.id)).toEqual([1, 2]);
    expect(v.heading).toBe('draft');
  });
  it('keeps every instance when the same plan is added repeatedly, hiding only the one being edited', () => {
    const v = visiblePlans([
      plan(1, 'active', true, 7), plan(2, 'active', true, 7),
      plan(3, 'in_cart', true, 7), plan(4, 'in_cart', true, 7, 2),
    ]);
    expect(v.rows.map((r: any) => r.id)).toEqual([1, 3, 4]);
  });
});

describe('#1538 stage 3 canEditLivePlan', () => {
  const base = { status: 'active', is_live: true, assignment_relationship: 'primary' as const, membership_plan_id: 5 };
  it('is offered on a paused plan', async () => {
    const { canEditLivePlan } = await import('../app/[locale]/members/membershipPlansView');
    expect(canEditLivePlan({ ...base, status: 'paused' })).toBe(true);
  });
  it('is not offered on an active plan (#4478)', async () => {
    const { canEditLivePlan } = await import('../app/[locale]/members/membershipPlansView');
    expect(canEditLivePlan(base)).toBe(false);
  });
  it('is not offered on an in-flight, linked, past or plan-less row', async () => {
    const { canEditLivePlan } = await import('../app/[locale]/members/membershipPlansView');
    expect(canEditLivePlan({ ...base, status: 'in_cart' })).toBe(false);
    expect(canEditLivePlan({ ...base, status: 'pending_payment' })).toBe(false);
    expect(canEditLivePlan({ ...base, status: 'paused', assignment_relationship: 'linked' })).toBe(false);
    expect(canEditLivePlan({ ...base, status: 'paused', is_live: false })).toBe(false);
    expect(canEditLivePlan({ ...base, status: 'paused', membership_plan_id: null })).toBe(false);
  });
});

describe('#2549: cancelled plans with a future end date stay Active', () => {
  it('lists them in Active rows, keeps past ones out', () => {
    const cancelledValid = { id: 1, status: 'cancelled', is_live: false, is_current: true } as any;
    const cancelledPast = { id: 2, status: 'cancelled', is_live: false, is_current: false } as any;
    const active = plan(3, 'active');
    expect(visiblePlans([cancelledValid, cancelledPast, active]).rows.map((p: any) => p.id)).toEqual([1, 3]);
  });
});

describe('#2659 stage 3: a Draft lists the plans cancelling at their period end beside it', () => {
  it('keeps a Cancels-on-End-Date plan, replaces the Active one, never lists a finished one', () => {
    const cancelling = { id: 1, status: 'active_cancel_at_period_end', is_live: false, is_current: true } as any;
    const finished = { id: 2, status: 'cancelled', is_live: false, is_current: false } as any;
    const v = visiblePlans([plan(3, 'active', true, 5), cancelling, finished, plan(4, 'in_cart', true, 5, 3)]);
    expect(v.rows.map((r: any) => r.id)).toEqual([1, 4]);
    expect(v.heading).toBe('draft');
  });
});

describe('#2742 pendingPaymentPlanSets', () => {
  const added = (plan_snapshot_id: number, plan_name: string) => ({ plan_snapshot_id, membership_plan_id: 7, plan_name, starts_at: '2026-11-12' });
  const set = (id: number, status: string, added_plans: any[], plans = added_plans): any =>
    ({ id, status, plans, added_plans, starts_at: '2026-11-12', amount_due: 30, expired: false, created_by: null });
  it('lists a plan awaiting payment that no assignment represents yet, with the amount it owes', () => {
    const rows = pendingPaymentPlanSets([set(1, 'pending_payment', [added(9, 'Gold')])]);
    expect(rows.map((r) => [r.plan_name, r.amount_due])).toEqual([['Gold', 30]]);
  });
  it('lists every such plan of a version, whichever was chosen first, and splits no amount between them (#4881)', () => {
    const rows = pendingPaymentPlanSets([set(1, 'pending_payment', [added(9, 'Gold'), added(10, 'Duo')])]);
    expect(rows.map((r) => [r.plan_name, r.amount_due])).toEqual([['Gold', null], ['Duo', null]]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });
  it('never lists a plan an assignment row already shows, a Draft, or a set with no plan', () => {
    expect(pendingPaymentPlanSets([
      set(1, 'pending_payment', [], [added(9, 'Gold')]), set(2, 'in_cart', [added(9, 'Gold')]), set(3, 'pending_payment', []),
    ])).toEqual([]);
  });
});

describe('#2966 stage 4 addedCartPlans', () => {
  const set = (status: string, added: any[]): any => ({ id: 5, status, plans: [], starts_at: null, amount_due: null, expired: false, created_by: 'Ana', added_plans: added });
  const a = { plan_snapshot_id: 9, membership_plan_id: 3, plan_name: 'Duo', starts_at: '2026-11-21' };
  it('lists the plans an in-flight version holds only as snapshots, with the version status', () => {
    const rows = addedCartPlans([set('in_cart', [a])]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'in_cart', plan_name: 'Duo', membership_plan_id: 3 });
  });
  it('lists nothing for a set that is not in flight or has no added plan', () => {
    expect(addedCartPlans([set('active', [a]), set('pending_payment', [a]), set('in_cart', [])])).toEqual([]);
  });
});

describe('#2966 stage 8 promotions on an added plan', () => {
  const set = (added: any[]): any => ({ id: 5, status: 'in_cart', plans: [], starts_at: null, amount_due: null, expired: false, created_by: 'Ana', added_plans: added });
  it('carries the added plan\'s Promotions onto its row and names them in order', () => {
    const promotions = [
      { id: 1, promotion_id: 7, promotion_name: 'Spring' },
      { id: 2, promotion_id: 8, promotion_name: null },
      { id: 3, promotion_id: 9, promotion_name: 'Family' },
    ];
    const [row] = addedCartPlans([set([{ plan_snapshot_id: 9, membership_plan_id: 3, plan_name: 'Duo', starts_at: null, promotions }])]);
    expect(row.promotions).toEqual(promotions);
    expect(addedPlanPromotionNames(row)).toEqual(['Spring', 'Family']);
  });
  it('names nothing for a plan with no Promotions reported', () => {
    const [row] = addedCartPlans([set([{ plan_snapshot_id: 9, membership_plan_id: 3, plan_name: 'Duo', starts_at: null }])]);
    expect(addedPlanPromotionNames(row)).toEqual([]);
  });
});

describe('#2966 stage 5 addedPlanRemovePath', () => {
  it('addresses the staff remove route by the set and the plan snapshot', () => {
    expect(addedPlanRemovePath({ id: 12 * 1_000_000 + 345, status: 'in_cart' })).toBe('/product-sets/12/plans/345');
  });
  it('offers nothing for a version past the Draft', () => {
    expect(addedPlanRemovePath({ id: 12 * 1_000_000 + 345, status: 'pending_payment' })).toBeNull();
  });
});

describe('#3114 planReactivationAction — Reactivate on a plan cancelling at its period end', () => {
  // Regression: the configuration read reports such a plan with is_live false, and the item was
  // only built inside the live plan's actions, so it never showed.
  it('offers Reactivate on a current Cancels at End Date plan that is not live', () => {
    expect(planReactivationAction({ status: 'active_cancel_at_period_end', is_current: true, assignment_relationship: 'primary' } as any)).toBe('mark');
  });
  it('offers the undo on a plan marked for reactivation', () => {
    expect(planReactivationAction({ status: 'to_be_reactivated', is_current: true, assignment_relationship: 'primary' } as any)).toBe('unmark');
  });
  it('offers nothing once the end date has passed, on a Linked plan, or on any other status', () => {
    expect(planReactivationAction({ status: 'active_cancel_at_period_end', is_current: false, assignment_relationship: 'primary' } as any)).toBeNull();
    expect(planReactivationAction({ status: 'active_cancel_at_period_end', is_current: true, assignment_relationship: 'linked' } as any)).toBeNull();
    for (const status of ['active', 'to_be_canceled', 'cancelled', 'in_cart', 'paused']) {
      expect(planReactivationAction({ status, is_current: true, assignment_relationship: 'primary' } as any)).toBeNull();
    }
  });
});

describe('#4434 / #4471 stage 2 canConfigureInCartPlan', () => {
  it('offers Edit on every In Cart plan, and never on a plan past the cart', () => {
    expect(canConfigureInCartPlan({ status: 'in_cart' })).toBe(true);
    expect(canConfigureInCartPlan({ status: 'pending_payment' })).toBe(false);
    expect(canConfigureInCartPlan({ status: 'active' })).toBe(false);
  });
});

describe('#3358 planImmediateCancellationAction — Cancel Immediately on a plan cancelling at its period end', () => {
  it('offers it only on a current Cancels at End Date plan, and the undo on a marked one', () => {
    expect(planImmediateCancellationAction({ status: 'active_cancel_at_period_end', is_current: true, assignment_relationship: 'primary' } as any)).toBe('mark');
    expect(planImmediateCancellationAction({ status: 'to_be_canceled_immediately', is_current: true, assignment_relationship: 'primary' } as any)).toBe('unmark');
    expect(planImmediateCancellationAction({ status: 'active_cancel_at_period_end', is_current: false, assignment_relationship: 'primary' } as any)).toBeNull();
    expect(planImmediateCancellationAction({ status: 'active_cancel_at_period_end', is_current: true, assignment_relationship: 'linked' } as any)).toBeNull();
    for (const status of ['active', 'to_be_canceled', 'to_be_reactivated', 'cancelled', 'in_cart', 'paused']) {
      expect(planImmediateCancellationAction({ status, is_current: true, assignment_relationship: 'primary' } as any)).toBeNull();
    }
  });
  it('keeps a marked plan listed beside an in-flight version until it is committed', () => {
    const v = visiblePlans([
      { ...plan(1, 'to_be_canceled_immediately', false), is_current: true },
      plan(2, 'in_cart'),
    ]);
    expect(v.rows.map((r) => r.id).sort()).toEqual([1, 2]);
  });
});
