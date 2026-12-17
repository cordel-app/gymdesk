import { describe, expect, it } from 'vitest';
import { configurationEndpoints } from '../components/assignedPlan/configurationEndpoints';

// #2966 stage 10 — the one editor writes an assignment through its own routes and a plan added to a
// cart through the stage-9 routes, by its plan snapshot.
describe('configurationEndpoints', () => {
  it('keeps an assignment on /user-memberships', () => {
    const e = configurationEndpoints({ kind: 'assignment', assignedPlanId: 7 });
    expect(e.feeBenefit).toBe('/user-memberships/7/fee-benefit');
    expect(e.benefits('session', 'session-benefits')).toBe('/user-memberships/7/session-benefits');
  });

  it('addresses a cart plan by its set and plan snapshot', () => {
    const e = configurationEndpoints({ kind: 'cart_plan', productSetId: 12, planSnapshotId: 345 });
    expect(e.feeBenefit).toBe('/product-sets/12/plans/345/fee-benefit');
    expect(e.benefits('periodical', 'periodical-benefits')).toBe('/product-sets/12/plans/345/benefits/periodical');
  });
});

describe('#4435 — the fee preview endpoint', () => {
  it('is offered for an assignment and not for a plan added to a cart', () => {
    expect(configurationEndpoints({ kind: 'assignment', assignedPlanId: 7 }).feeBenefitPreview).toBe('/user-memberships/7/fee-benefit/preview');
    expect(configurationEndpoints({ kind: 'cart_plan', productSetId: 12, planSnapshotId: 345 }).feeBenefitPreview).toBeNull();
  });
});
