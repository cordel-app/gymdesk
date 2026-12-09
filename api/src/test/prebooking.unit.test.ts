import { describe, expect, it } from 'vitest';
import { bookingEntitlementState, expectsRenewedCredit, prebookingStillDue, renewingServices, replenishmentExpected, unfundedPrebookingCount } from '../domain/prebooking';

describe('expectsRenewedCredit (#3648)', () => {
  const g = (kind: any, professional_service_id: number) => ({ kind, professional_service_id });
  it('a plan Session Benefit or a recurring Product line of a required service renews', () => {
    expect(expectsRenewedCredit([g('plan_session', 1)], [1])).toBe(true);
    expect(expectsRenewedCredit([g('membership_service', 2)], [1, 2])).toBe(true);
  });
  it('a package, a Promotion grant or a correction does not', () => {
    expect(expectsRenewedCredit([g('class_package', 1), g('promotion_session', 1), g('manual_adjustment', 1)], [1])).toBe(false);
  });
  it('a renewing source of another service does not; a chosen service narrows the required ones', () => {
    expect(expectsRenewedCredit([g('plan_session', 3)], [1])).toBe(false);
    expect(expectsRenewedCredit([g('plan_session', 2)], [1, 2], 1)).toBe(false);
    expect(expectsRenewedCredit([g('plan_session', 2)], [1, 2], 9)).toBe(true);
  });
});

describe('bookingEntitlementState', () => {
  it('reads a booked row as Booked or Pre-booked and nothing else', () => {
    expect(bookingEntitlementState({ status: 'booked' })).toBe('booked');
    expect(bookingEntitlementState({ status: 'pre_booked' })).toBe('pre_booked');
    expect(bookingEntitlementState({ status: 'waitlisted' })).toBeNull();
    expect(bookingEntitlementState({ status: 'cancelled' })).toBeNull();
  });
});

describe('#3648 stage 2: renewing services and whether a pre-booking is still due', () => {
  const plan = { kind: 'plan_session' as const, professional_service_id: 1, professional_service_name: 'PT' };
  const line = { kind: 'membership_service' as const, professional_service_id: 2, professional_service_name: 'Duo' };
  const pkg = { kind: 'class_package' as const, professional_service_id: 3, professional_service_name: 'Yoga' };

  it('lists each renewing service once, never a one-off source', () => {
    expect(renewingServices([plan, plan, line, pkg])).toEqual([
      { professional_service_id: 1, name: 'PT' }, { professional_service_id: 2, name: 'Duo' },
    ]);
  });

  it('is still due while a renewing source of the booking service is held', () => {
    expect(prebookingStillDue([plan], [1, 2], 1)).toBe(true);
    expect(prebookingStillDue([plan], [1, 2], null)).toBe(true);
  });

  it('is no longer due once only one-off sources (or nothing) remain', () => {
    expect(prebookingStillDue([pkg], [3], 3)).toBe(false);
    expect(prebookingStillDue([], [1], 1)).toBe(false);
    expect(prebookingStillDue([line], [1, 2], 1)).toBe(false);
  });

  it('never releases a booking whose occurrence requires no service any more', () => {
    expect(prebookingStillDue([], [], null)).toBe(true);
  });
});

describe('#3895 stage 2: the recurring-slot booking horizon', () => {
  it('is today and the six following gym-local days', async () => {
    const { bookingHorizonEndDate, isWithinBookingHorizon, gymLocalDate } = await import('../domain/prebooking');
    const now = new Date('2026-12-03T23:30:00Z');
    // 23:30 UTC is already 4 December in Madrid.
    expect(bookingHorizonEndDate('UTC', now)).toBe('2026-12-10');
    expect(bookingHorizonEndDate('Europe/Madrid', now)).toBe('2026-12-11');
    expect(isWithinBookingHorizon('2026-12-09', '2026-12-10')).toBe(true);
    expect(isWithinBookingHorizon('2026-12-10', '2026-12-10')).toBe(false);
    expect(gymLocalDate(new Date('2026-12-10T23:30:00Z'), 'Europe/Madrid')).toBe('2026-12-11');
  });
});

describe('unfundedPrebookingCount (#4138)', () => {
  const g = (kind: any, professional_service_id: number, renews_until: string | null = null) => ({ kind, professional_service_id, renews_until });
  const dates = ['2026-12-10', '2026-12-12', '2026-12-14'];

  it('counts every session when there is no balance and nothing renews (a one-off package used up)', () => {
    expect(unfundedPrebookingCount(dates, 0, [g('class_package', 1)], 1)).toBe(3);
  });
  it('an available unit funds the earliest session first', () => {
    expect(unfundedPrebookingCount(dates, 1, [], 1)).toBe(2);
    expect(unfundedPrebookingCount(dates, 5, [], 1)).toBe(0);
  });
  it('an open-ended renewing source of the service funds them all', () => {
    expect(unfundedPrebookingCount(dates, 0, [g('plan_session', 1)], 1)).toBe(0);
    expect(unfundedPrebookingCount(dates, 0, [g('membership_service', 1)], 1)).toBe(0);
  });
  it('a renewing source of another service funds nothing', () => {
    expect(unfundedPrebookingCount(dates, 0, [g('plan_session', 2)], 1)).toBe(3);
  });
  it('a source ending before a session stops funding it from that date', () => {
    expect(unfundedPrebookingCount(dates, 0, [g('plan_session', 1, '2026-12-12')], 1)).toBe(1);
    expect(replenishmentExpected([g('plan_session', 1, '2026-12-12')], 1, '2026-12-12')).toBe(true);
    expect(replenishmentExpected([g('plan_session', 1, '2026-12-12')], 1, '2026-12-13')).toBe(false);
  });
});
