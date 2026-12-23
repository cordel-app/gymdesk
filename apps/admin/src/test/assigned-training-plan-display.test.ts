import { describe, expect, it } from 'vitest';
import { UNSET_VALUE, assignmentName, listedTrainingPlan } from '../lib/assignedTrainingPlanDisplay';

// #4725 — the global list and the Member card show the assignment row's own name and status.

const plan = { name: 'Plan', display_name: 'Pla', status: 'completed' };

describe('listedTrainingPlan', () => {
  it('shows the assignment values untouched when the plan differs', () => {
    expect(listedTrainingPlan({ ...plan, member_training_plan_id: 1, member_training_plan_name: 'Mine', member_training_plan_status: 'active' }))
      .toEqual({ name: 'Mine', status: 'active' });
  });

  it.each([null, ''])('reads an assignment name of %j as unset, never as the plan name', (name) => {
    expect(listedTrainingPlan({ ...plan, member_training_plan_id: 1, member_training_plan_name: name, member_training_plan_status: 'cancelled' }))
      .toEqual({ name: UNSET_VALUE, status: 'cancelled' });
    expect(assignmentName(name)).toBe(UNSET_VALUE);
  });

  it('shows a Draft that has no assignment by its own values', () => {
    expect(listedTrainingPlan({ name: 'New', status: 'draft', member_training_plan_id: null, member_training_plan_name: null, member_training_plan_status: null }))
      .toEqual({ name: 'New', status: 'draft' });
  });
});
