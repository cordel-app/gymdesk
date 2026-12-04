// #3895 stage 4 — the save-time balance warning's shortfall rule.
import { describe, expect, it } from 'vitest';
import { balanceShortfalls, balanceWarningAccepted, horizonBookingCount } from '../domain/scheduleBalanceWarning';

describe('balanceShortfalls', () => {
  it('reports nobody when every need is covered', () => {
    expect(balanceShortfalls([{ member_id: 1, wallet_key: 'f1', needed: 2, available: 2 }])).toEqual([]);
  });

  it('draws a shared family wallet down member by member', () => {
    expect(balanceShortfalls([
      { member_id: 1, wallet_key: 'f1', needed: 2, available: 3 },
      { member_id: 2, wallet_key: 'f1', needed: 2, available: 3 },
    ])).toEqual([{ member_id: 2, needed: 2, available: 1, shortfall: 1 }]);
  });

  it('keeps separate wallets apart', () => {
    expect(balanceShortfalls([
      { member_id: 1, wallet_key: 'f1', needed: 2, available: 2 },
      { member_id: 2, wallet_key: 'f2', needed: 1, available: 0 },
    ])).toEqual([{ member_id: 2, needed: 1, available: 0, shortfall: 1 }]);
  });
});

describe('horizonBookingCount', () => {
  const slot = { weekday: 3, start_time: '09:00', end_time: '10:00', activity_type_id: 1, professional_service_id: 7, center_id: null };
  const days: any = [{
    weekday: 3,
    slots: [{
      ...slot,
      dates: [
        { date: '2026-12-02', calendar_event_id: 1, status: 'available' },
        { date: '2026-12-09', calendar_event_id: 2, status: 'already_booked' },
        { date: '2026-12-16', calendar_event_id: 3, status: 'available' },
      ],
    }],
  }];

  it('counts only bookable dates before the horizon end', () => {
    expect(horizonBookingCount(days, [slot], '2026-12-17')).toBe(2);
    expect(horizonBookingCount(days, [slot], '2026-12-10')).toBe(1);
  });
});

describe('balanceWarningAccepted', () => {
  it('only an explicit true accepts', () => {
    expect(balanceWarningAccepted(true)).toBe(true);
    for (const v of [undefined, null, 'true', 1, false]) expect(balanceWarningAccepted(v)).toBe(false);
  });
});
