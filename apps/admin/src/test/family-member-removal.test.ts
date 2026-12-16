import { describe, expect, it } from 'vitest';
import {
  blockingFromRefusal, joinStep, movingFromJoinRefusal, removalPlanHref, removalProductHref, removalStep,
  type JoinPreview, type RemovalPreview,
} from '@/lib/familyMemberRemoval';

const plan = { anchor_plan_snapshot_id: 120, product_set_owner_member_id: 3, name: 'Duo', image_thumbnail_url: null };
const product = { line_id: 55, product_set_owner_member_id: 3, name: 'Locker', image_thumbnail_url: null };
const none = { plans: [], products: [] };
const preview = (p: Partial<RemovalPreview>): RemovalPreview => ({ member_id: 9, can_remove: true, blocking: none, moving: none, ...p });

describe('#4483 stage 3 — which dialog a Remove opens', () => {
  it('a shared plan or shared Product blocks, even when individual items would also move', () => {
    expect(removalStep(preview({ can_remove: false, blocking: { plans: [plan], products: [] }, moving: { plans: [plan], products: [] } })))
      .toEqual({ kind: 'blocked', items: { plans: [plan], products: [] } });
    expect(removalStep(preview({ can_remove: false, blocking: { plans: [], products: [product] } })).kind).toBe('blocked');
  });

  it('individual items to move ask to confirm what moves', () => {
    expect(removalStep(preview({ moving: { plans: [], products: [product] } })))
      .toEqual({ kind: 'move', items: { plans: [], products: [product] } });
  });

  it('nothing to block or move, a refusal with nothing to list, or no preview is the plain question', () => {
    expect(removalStep(preview({}))).toEqual({ kind: 'confirm' });
    expect(removalStep(preview({ can_remove: false }))).toEqual({ kind: 'confirm' });
    expect(removalStep(null)).toEqual({ kind: 'confirm' });
  });
});

describe('#4483 stage 3 — a refused DELETE', () => {
  it('reads the blocking items of a 409 removal_blocked', () => {
    const err = { status: 409, body: { code: 'removal_blocked', blocking: { plans: [plan], products: [] } } };
    expect(blockingFromRefusal(err)).toEqual({ plans: [plan], products: [] });
  });

  it('is null for any other failure', () => {
    expect(blockingFromRefusal({ status: 409, body: { code: 'owner_cannot_be_removed' } })).toBeNull();
    expect(blockingFromRefusal(new Error('network'))).toBeNull();
    expect(blockingFromRefusal(null)).toBeNull();
  });
});

describe('#4483 stage 3 — where an item links to', () => {
  it("a plan opens on its owner's Products tab, expanded", () => {
    expect(removalPlanHref(plan, 'es')).toBe('/es/members?member=3&tab=products_services&plan=120');
  });
  it("a recurring Product opens its owner's Products tab", () => {
    expect(removalProductHref(product, 'en')).toBe('/en/members?member=3&tab=products_services');
  });
});

describe('#4485 — which dialog an Add member opens', () => {
  const join = (p: Partial<JoinPreview>): JoinPreview => ({
    member_id: 9, name: 'Ana', image_url: null, image_thumbnail_url: null, modified_at: null,
    can_join: true, requires_confirmation: false, blocking: none, moving: none, ...p,
  });
  it('a shared item blocks; individual items ask to confirm the transfer; nothing to hand over adds directly', () => {
    expect(joinStep(join({ can_join: false, blocking: { plans: [plan], products: [] }, moving: { plans: [], products: [product] } })).kind)
      .toBe('blocked');
    expect(joinStep(join({ requires_confirmation: true, moving: { plans: [plan], products: [] } })))
      .toEqual({ kind: 'move', items: { plans: [plan], products: [] } });
    expect(joinStep(join({}))).toEqual({ kind: 'confirm' });
    expect(joinStep(null)).toEqual({ kind: 'confirm' });
  });

  it('reads a refused POST: join_blocked lists what blocks, join_confirmation_required what moves', () => {
    expect(blockingFromRefusal({ body: { code: 'join_blocked', blocking: { plans: [plan], products: [] } } }, 'join_blocked'))
      .toEqual({ plans: [plan], products: [] });
    expect(blockingFromRefusal({ body: { code: 'join_blocked', blocking: { plans: [plan], products: [] } } })).toBeNull();
    expect(movingFromJoinRefusal({ body: { code: 'join_confirmation_required', moving: { plans: [], products: [product] } } }))
      .toEqual({ plans: [], products: [product] });
    expect(movingFromJoinRefusal({ body: { code: 'join_blocked' } })).toBeNull();
  });
});
