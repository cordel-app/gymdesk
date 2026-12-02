// #3818 — the staff plan pickers offer every Active plan, Public or Staff Only,
// list a Draft as not selectable, and leave paused or inactive plans out.
import { describe, expect, it } from 'vitest';
import { isListedInStaffPlanPicker, isStaffAssignablePlan } from '@/lib/planAssignability';

describe('staff plan picker (#3818)', () => {
  it('selects an Active plan whatever its enrollment status', () => {
    expect(isStaffAssignablePlan({ lifecycle_status: 'active' })).toBe(true);
  });
  it('lists a Draft without making it selectable', () => {
    expect(isListedInStaffPlanPicker({ lifecycle_status: 'draft' })).toBe(true);
    expect(isStaffAssignablePlan({ lifecycle_status: 'draft' })).toBe(false);
  });
  it('leaves paused and inactive plans out', () => {
    for (const s of ['paused', 'inactive']) {
      expect(isListedInStaffPlanPicker({ lifecycle_status: s })).toBe(false);
    }
  });
});
