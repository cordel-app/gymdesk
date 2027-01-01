import { describe, expect, it } from 'vitest';
import {
  billingEventsHref, debtBarPercent, isMonthDrillable, memberDebtHref, monthDrilldownHref, monthDrilldownStatuses,
} from '@/app/[locale]/payments/dashboard/dashboardDrilldown';
import { filtersFromUrl } from '@/app/[locale]/payments/billing-events/billingEventFilters';
import { monthlyBillingBars } from '@/app/[locale]/payments/dashboard/monthlyBillingView';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';

// #4453 — every figure of Payments → Dashboard opens the Billing Events list
// through the list's own URL contract, so the list starts with those filters.

const reopen = (href: string) => filtersFromUrl(new URL(href, 'http://x').searchParams);

const row = (month: string, paid: number, scheduled: number, forecasted: number) => {
  const [y, m] = month.split('-').map(Number);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { month, start: `${month}-01`, end, paid, scheduled, forecasted, total: paid + scheduled + forecasted };
};

describe('billingEventsHref', () => {
  it('opens the list with the date range and statuses selected', () => {
    const href = billingEventsHref('es', { from: '2027-01-01', to: '2027-01-31', status: ['scheduled'] });
    expect(href.startsWith('/es/payments/billing-events?')).toBe(true);
    const f = reopen(href);
    expect([f.from, f.to, f.status]).toEqual(['2027-01-01', '2027-01-31', ['scheduled']]);
  });

  it('carries several statuses for the Failed / Overdue card', () => {
    expect(reopen(billingEventsHref('en', { status: ['overdue', 'failed'] })).status).toEqual(['overdue', 'failed']);
  });
});

describe('monthly bar drill-down', () => {
  it('opens the month with the statuses its bar adds up — paid only in the current month', () => {
    const current = row('2026-12', 10, 20, 0);
    const later = row('2027-02', 0, 20, 5);
    expect(monthDrilldownStatuses(current, '2026-12-15')).toContain('paid');
    expect(monthDrilldownStatuses(later, '2026-12-15')).not.toContain('paid');
    const f = reopen(monthDrilldownHref('en', later, '2026-12-15'));
    expect([f.from, f.to]).toEqual(['2027-02-01', '2027-02-28']);
    expect(f.status).toEqual(['scheduled', 'pending', 'failed', 'overdue']);
  });

  it('is not drillable when only forecast, which the list cannot show, makes up the month', () => {
    expect(isMonthDrillable(row('2027-06', 0, 0, 80))).toBe(false);
    expect(isMonthDrillable(row('2027-06', 0, 1, 80))).toBe(true);
  });

  it('lets every bar select its month, a forecast-only one included (#4912)', () => {
    const bars = monthlyBillingBars({ today: '2026-12-15', months: [row('2026-12', 5, 0, 0), row('2027-06', 0, 0, 80)] }, DEFAULT_GYM_FORMAT);
    expect(bars.map((b) => b.clickable)).toEqual([true, true]);
  });
});

describe('member debt drill-down', () => {
  it('filters by the member id, never by the name alone', () => {
    const f = reopen(memberDebtHref('ca', { member_id: 42, member_name: 'Ann Debt' }, ['overdue', 'failed']));
    expect(f.memberId).toBe(42);
    expect(f.memberName).toBe('Ann Debt');
    expect(f.status).toEqual(['overdue', 'failed']);
  });

  it('sizes a bar in proportion to the largest debt, a sliver at least', () => {
    expect(debtBarPercent(50, 100)).toBe(50);
    expect(debtBarPercent(100, 100)).toBe(100);
    expect(debtBarPercent(0.01, 1000)).toBe(2);
    expect(debtBarPercent(0, 100)).toBe(0);
    expect(debtBarPercent(5, 0)).toBe(0);
  });
});
