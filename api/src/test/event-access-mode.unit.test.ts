// #4608: the Public / Private / Requires Professional Services label of a
// Calendar Event, by the rules booking and privacy already apply.
import { describe, expect, it } from 'vitest';
import { eventAccessMode, type EventAccessInput } from '../domain/eventAccessMode';

const occurrence = (over: Partial<EventAccessInput> = {}): EventAccessInput => ({
  eventType: null,
  activityTypeId: 7,
  publicEvent: false,
  activityServiceCount: 0,
  eligibleServicesOverride: false,
  effectiveServiceCount: 0,
  ...over,
});
const standalone = (over: Partial<EventAccessInput> = {}) => occurrence({ activityTypeId: null, publicEvent: null, ...over });

describe('eventAccessMode — a standalone event', () => {
  it.each(['public', 'private', 'professional_services'] as const)('its own Event type %s decides', (type) => {
    expect(eventAccessMode(standalone({ eventType: type, effectiveServiceCount: 3 }))).toBe(type);
  });

  it('a legacy one with no type requires a service only when it lists one', () => {
    expect(eventAccessMode(standalone({ eligibleServicesOverride: true, effectiveServiceCount: 1 }))).toBe('professional_services');
    expect(eventAccessMode(standalone())).toBe('public');
  });
});

describe('eventAccessMode — an Activity occurrence', () => {
  it('a Public Event Activity is Public, whatever services it names', () => {
    expect(eventAccessMode(occurrence({ publicEvent: true, activityServiceCount: 2, effectiveServiceCount: 2 }))).toBe('public');
  });

  it('a non-public Activity naming services requires one of them', () => {
    expect(eventAccessMode(occurrence({ activityServiceCount: 1, effectiveServiceCount: 1 }))).toBe('professional_services');
  });

  it('a non-public Activity naming none is Private (#2558)', () => {
    expect(eventAccessMode(occurrence())).toBe('private');
  });

  it('an occurrence\'s own list wins: services of its own require one, even under a Private Activity', () => {
    expect(eventAccessMode(occurrence({ eligibleServicesOverride: true, effectiveServiceCount: 1 }))).toBe('professional_services');
  });

  it('an occurrence that overrides with an empty list is open to anyone', () => {
    expect(eventAccessMode(occurrence({ activityServiceCount: 2, eligibleServicesOverride: true, effectiveServiceCount: 0 }))).toBe('public');
  });
});
