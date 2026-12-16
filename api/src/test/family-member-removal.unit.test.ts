// #4483 stage 1 — what removing a non-owner member from their family blocks and moves.
import { describe, expect, it } from 'vitest';
import { analyseFamilyMemberRemoval, type RemovalPlan, type RemovalProductLine } from '../domain/familyMemberRemoval';

const OWNER = 1;
const LEAVER = 2;
const KID = 3;

const plan = (assignmentId: number, beneficiaryIds: number[], productSetOwnerId = OWNER): RemovalPlan => ({
  assignmentId, productSetId: 10, productSetOwnerId, membershipPlanId: 5, name: `Plan ${assignmentId}`,
  imageThumbnailUrl: null, beneficiaryIds,
});
const line = (lineId: number, over: Partial<RemovalProductLine> = {}): RemovalProductLine => ({
  lineId, productSetId: 10, productSetOwnerId: OWNER, productId: 7, name: `Line ${lineId}`, imageThumbnailUrl: null,
  assignedMemberId: LEAVER, shared: false, linkedToProfessionalService: false, ...over,
});
const run = (plans: RemovalPlan[], productLines: RemovalProductLine[] = []) =>
  analyseFamilyMemberRemoval({ departingMemberId: LEAVER, plans, productLines });

describe('analyseFamilyMemberRemoval', () => {
  it('a member with nothing of their own can be removed and moves nothing', () => {
    const a = run([plan(1, [OWNER]), plan(2, [KID])], [line(9, { assignedMemberId: KID })]);
    expect(a.canRemove).toBe(true);
    expect(a.moving).toEqual({ plans: [], products: [] });
  });

  it('a Duo or Family plan covering the member and anybody else blocks the removal', () => {
    const a = run([plan(1, [OWNER, LEAVER]), plan(2, [LEAVER, KID, OWNER])]);
    expect(a.canRemove).toBe(false);
    expect(a.blocking.plans.map((p) => [p.assignmentId, p.reason])).toEqual([[1, 'shared_plan'], [2, 'shared_plan']]);
  });

  it('a plan covering the member alone, held in the owner set, moves with them', () => {
    const a = run([plan(1, [LEAVER]), plan(2, [OWNER])]);
    expect(a.canRemove).toBe(true);
    expect(a.moving.plans.map((p) => p.assignmentId)).toEqual([1]);
  });

  it('a plan in the member own set already is theirs: it neither moves nor blocks', () => {
    const a = run([plan(1, [LEAVER], LEAVER)]);
    expect(a.canRemove).toBe(true);
    expect(a.moving.plans).toEqual([]);
  });

  it('a standalone recurring line assigned to the member moves; one of another member stays', () => {
    const a = run([], [line(1), line(2, { assignedMemberId: KID })]);
    expect(a.canRemove).toBe(true);
    expect(a.moving.products.map((l) => l.lineId)).toEqual([1]);
  });

  it('a Family (shared) Product line blocks, unless it is a Professional Service product, which stays with the family', () => {
    const blocked = run([], [line(1, { shared: true, assignedMemberId: null })]);
    expect(blocked.canRemove).toBe(false);
    expect(blocked.blocking.products.map((l) => [l.lineId, l.reason])).toEqual([[1, 'shared_product']]);

    const ps = run([], [line(2, { shared: true, assignedMemberId: null, linkedToProfessionalService: true })]);
    expect(ps.canRemove).toBe(true);
    expect(ps.moving.products).toEqual([]);
  });

  it('an individual line with no stored assignee reads as the set owner and stays', () => {
    const a = run([], [line(1, { assignedMemberId: null })]);
    expect(a.canRemove).toBe(true);
    expect(a.moving.products).toEqual([]);
  });

  it('a blocker is reported beside what would move', () => {
    const a = run([plan(1, [LEAVER]), plan(2, [OWNER, LEAVER])], [line(3)]);
    expect(a.canRemove).toBe(false);
    expect(a.blocking.plans.map((p) => p.assignmentId)).toEqual([2]);
    expect(a.moving.plans.map((p) => p.assignmentId)).toEqual([1]);
    expect(a.moving.products.map((l) => l.lineId)).toEqual([3]);
  });
});
