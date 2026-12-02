// #3090 stage 11 — which family members a new schedule rule ticks by default.
import { describe, expect, it } from 'vitest';
import { defaultRuleMemberIds, type RegularServiceSource } from '../domain/scheduleEntries';

const src = (sid: number, kind: 'plan' | 'product', id: number, member: number): RegularServiceSource =>
  ({ professional_service_id: sid, kind, source_id: id, member_id: member });

describe('defaultRuleMemberIds', () => {
  it('takes every member of the first plan providing the service', () => {
    const out = defaultRuleMemberIds([src(1, 'plan', 20, 4), src(1, 'plan', 10, 3), src(1, 'plan', 10, 2), src(1, 'plan', 10, 3)]);
    expect(out.get(1)).toEqual([2, 3]);
  });

  it('prefers a plan to a recurring Product, and uses a Product when no plan provides it', () => {
    expect(defaultRuleMemberIds([src(1, 'product', 1, 8), src(1, 'plan', 50, 2)]).get(1)).toEqual([2]);
    expect(defaultRuleMemberIds([src(1, 'product', 6, 8), src(1, 'product', 5, 9)]).get(1)).toEqual([9]);
  });

  it('answers per service and nothing for a service with no regular source', () => {
    const out = defaultRuleMemberIds([src(1, 'plan', 10, 2), src(2, 'plan', 11, 3)]);
    expect(out.get(2)).toEqual([3]);
    expect(out.has(3)).toBe(false);
  });
});
