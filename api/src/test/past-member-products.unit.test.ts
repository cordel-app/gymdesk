// #3847 — which one-time purchase the Admin lists under Past Products.
import { describe, expect, it } from 'vitest';
import { memberProductSection, pastPurchaseEndDate } from '../domain/pastMemberProducts';

const today = '2026-12-03';
const row = (status: string, valid_until: string | null, cancelled_on: string | null) => ({ status, valid_until, cancelled_on });

describe('pastPurchaseEndDate (#3847)', () => {
  it('a paid purchase whose last valid day has gone by is past on that day', () => {
    expect(pastPurchaseEndDate(row('active', '2026-12-02', null), today)).toBe('2026-12-02');
  });
  it('a paid purchase valid today or later, or with no validity, is current', () => {
    expect(pastPurchaseEndDate(row('active', '2026-12-03', null), today)).toBeNull();
    expect(pastPurchaseEndDate(row('active', null, null), today)).toBeNull();
  });
  it('a cancelled purchase is past once its cancellation takes effect (#3539)', () => {
    expect(pastPurchaseEndDate(row('active', '2026-11-30', '2026-11-10'), today)).toBe('2026-11-30');
    expect(pastPurchaseEndDate(row('active', null, '2026-12-03'), today)).toBe('2026-12-03');
    expect(pastPurchaseEndDate(row('active', '2026-12-31', '2026-11-10'), today)).toBeNull();
  });
  it('a purchase never held (unpaid, in the cart, awaiting payment) is never past', () => {
    expect(pastPurchaseEndDate(row('cancelled', '2020-01-01', null), today)).toBeNull();
    expect(pastPurchaseEndDate(row('in_cart', '2020-01-01', null), today)).toBeNull();
    expect(pastPurchaseEndDate(row('pending_payment', '2020-01-01', '2020-01-01'), today)).toBeNull();
  });
});

describe('memberProductSection (#3847 reopened)', () => {
  it('lists an unpaid attempt in neither section', () => {
    expect(memberProductSection(row('cancelled', null, null), today)).toBeNull();
    expect(memberProductSection(row('cancelled', '2020-01-01', '2020-01-01'), today)).toBeNull();
  });
  it('lists In Cart, Pending payment, Active and a cancelling purchase as current', () => {
    expect(memberProductSection(row('in_cart', null, null), today)).toBe('current');
    expect(memberProductSection(row('pending_payment', null, null), today)).toBe('current');
    expect(memberProductSection(row('active', null, null), today)).toBe('current');
    expect(memberProductSection(row('active', '2026-12-31', '2026-11-10'), today)).toBe('current');
  });
  it('lists a held purchase that ended as past', () => {
    expect(memberProductSection(row('active', '2026-12-02', null), today)).toBe('past');
    expect(memberProductSection(row('active', null, '2026-12-01'), today)).toBe('past');
  });
});
