// #3818 — the two channels' plan assignability rules.
import { describe, expect, it } from 'vitest';
import { planAssignabilityRefusal } from '../domain/planAssignability';

describe('planAssignabilityRefusal', () => {
  const cases: Array<[string, string, 'staff' | 'member', boolean]> = [
    ['active', 'public', 'staff', true],
    ['active', 'staff_only', 'staff', true],
    ['active', 'public', 'member', true],
    ['active', 'staff_only', 'member', false],
    ...(['draft', 'paused', 'inactive'] as const).flatMap((l) => [
      [l, 'public', 'staff', false], [l, 'staff_only', 'staff', false],
      [l, 'public', 'member', false], [l, 'staff_only', 'member', false],
    ] as Array<[string, string, 'staff' | 'member', boolean]>),
  ];
  it.each(cases)('%s + %s on the %s channel → assignable %s', (lifecycle, enrollment, channel, ok) => {
    expect(planAssignabilityRefusal({ lifecycle_status: lifecycle, enrollment_status: enrollment }, channel) === null).toBe(ok);
  });
});
