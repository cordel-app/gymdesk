// #3735 — an occurrence's effective capacity is the lowest applicable limit.
import { describe, expect, it } from 'vitest';
import { effectiveEventCapacity } from '../domain/eventCapacity';

const base = { eventCapacity: null, activityCapacity: 10, spaceCapacity: null, serviceCapacity: null };

describe('effectiveEventCapacity', () => {
  it("is the Activity's maximum when nothing else limits it", () => {
    expect(effectiveEventCapacity(base)).toBe(10);
  });

  it("takes the occurrence's own override in place of the Activity's maximum", () => {
    expect(effectiveEventCapacity({ ...base, eventCapacity: 6 })).toBe(6);
    expect(effectiveEventCapacity({ ...base, eventCapacity: 14 })).toBe(14);
  });

  it('is the Activity limit when it is the lowest', () => {
    expect(effectiveEventCapacity({ ...base, activityCapacity: 4, spaceCapacity: 8, serviceCapacity: 6 })).toBe(4);
  });

  it('is the Space capacity when it is the lowest', () => {
    expect(effectiveEventCapacity({ ...base, spaceCapacity: 3, serviceCapacity: 6 })).toBe(3);
  });

  it('is the Professional Service maximum when it is the lowest', () => {
    expect(effectiveEventCapacity({ ...base, spaceCapacity: 8, serviceCapacity: 2 })).toBe(2);
  });

  it('caps an override by the Space and the service too', () => {
    expect(effectiveEventCapacity({ ...base, eventCapacity: 20, spaceCapacity: 12 })).toBe(12);
  });

  it('treats an unset limit as unlimited, never as zero', () => {
    expect(effectiveEventCapacity({ ...base, spaceCapacity: null, serviceCapacity: undefined })).toBe(10);
    expect(effectiveEventCapacity({ eventCapacity: null, activityCapacity: null, spaceCapacity: null, serviceCapacity: null })).toBeNull();
    expect(effectiveEventCapacity({ eventCapacity: null, activityCapacity: null, spaceCapacity: 5, serviceCapacity: null })).toBe(5);
  });
});

// #4622 — an Activity occurrence offering Professional Services is not limited by
// the Activity's capacity: the largest service limit, capped by the Space.
describe('effectiveEventCapacity with offered Professional Services (#4622)', () => {
  it("ignores the Activity's capacity and its occurrence override", () => {
    expect(effectiveEventCapacity({ ...base, activityCapacity: 1, offeredServiceMaxes: [2] })).toBe(2);
    expect(effectiveEventCapacity({ ...base, eventCapacity: 1, offeredServiceMaxes: [2] })).toBe(2);
  });

  it('is capped by the Space, and an unset Space adds no limit', () => {
    expect(effectiveEventCapacity({ ...base, activityCapacity: 1, spaceCapacity: 1, offeredServiceMaxes: [2] })).toBe(1);
    expect(effectiveEventCapacity({ ...base, activityCapacity: 1, spaceCapacity: null, offeredServiceMaxes: [3] })).toBe(3);
  });

  it('fits the largest offered service; one with no maximum counts as the Activity limit', () => {
    expect(effectiveEventCapacity({ ...base, activityCapacity: 1, offeredServiceMaxes: [1, 2, 4] })).toBe(4);
    expect(effectiveEventCapacity({ ...base, activityCapacity: 5, offeredServiceMaxes: [2, null] })).toBe(5);
    expect(effectiveEventCapacity({ ...base, activityCapacity: 5, offeredServiceMaxes: [null] })).toBe(5);
  });

  it('keeps the #3735 rule when no service is offered', () => {
    expect(effectiveEventCapacity({ ...base, activityCapacity: 1, spaceCapacity: 5, offeredServiceMaxes: [] })).toBe(1);
  });
});
