import { describe, expect, it } from 'vitest';
import { planGoalDetail } from '../lib/nutritionPlanGoal';

// #4698 — a goal's quantity and unit are optional independently; the plan tree writes only
// the parts the goal has, never "null" or a dangling separator.
describe('planGoalDetail', () => {
  it.each([
    [{ quantity: '1.00', unit: 'g', frequency: 'daily' }, '1.00 g · daily'],
    [{ quantity: '3.00', unit: null, frequency: 'daily' }, '3.00 · daily'],
    [{ quantity: null, unit: 'h', frequency: 'daily' }, 'h · daily'],
    [{ quantity: null, unit: null, frequency: 'daily' }, 'daily'],
    [{ quantity: 0, unit: 'g', frequency: 'daily' }, '0 g · daily'],
    [{ quantity: null, unit: null, frequency: null }, ''],
  ])('%o reads as "%s"', (goal, expected) => {
    expect(planGoalDetail(goal)).toBe(expected);
  });
});
