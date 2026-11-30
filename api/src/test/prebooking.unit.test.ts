import { describe, expect, it } from 'vitest';
import { bookingEntitlementState, expectsRenewedCredit } from '../domain/prebooking';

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
    expect(bookingEntitlementState({ status: 'booked', prebooked_at: null })).toBe('booked');
    expect(bookingEntitlementState({ status: 'booked', prebooked_at: '2026-11-30' })).toBe('pre_booked');
    expect(bookingEntitlementState({ status: 'waitlisted', prebooked_at: null })).toBeNull();
  });
});
