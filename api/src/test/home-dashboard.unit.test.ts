// #1367: Home dashboard — the pure rules (date windows, role access, task visibility).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  dayWindow, weekWindow, parseDashboardDate, completedWeekWindows, attendanceKpis, homeAccess, visibleTasks, groupPendingPaymentEvents, pendingPaymentEventStatus, resolveTimeZone, unpaidMandatoryStatus,
} from '../domain/homeDashboard';

describe('parseDashboardDate', () => {
  it('accepts a real date and refuses everything else', () => {
    expect(parseDashboardDate('2026-10-11')).toBe('2026-10-11');
    expect(parseDashboardDate('2026-02-31')).toBeNull();
    expect(parseDashboardDate('11/10/2026')).toBeNull();
    expect(parseDashboardDate(undefined)).toBeNull();
  });
});

describe('dayWindow', () => {
  it('is the gym-local day as UTC instants', () => {
    // Madrid is UTC+2 in October (DST).
    expect(dayWindow('2026-10-11', 'Europe/Madrid')).toEqual({ from: '2026-10-10 22:00:00', to: '2026-10-11 22:00:00' });
  });
  it('is 25 hours long on the day DST ends', () => {
    const w = dayWindow('2026-10-25', 'Europe/Madrid');
    expect(w).toEqual({ from: '2026-10-24 22:00:00', to: '2026-10-25 23:00:00' });
  });
});

describe('weekWindow', () => {
  it('starts on the gym first day of week (Monday = 1)', () => {
    // 2026-10-11 is a Sunday → the week started Monday 2026-10-05.
    expect(weekWindow('2026-10-11', 'UTC', 1)).toEqual({ from: '2026-10-05 00:00:00', to: '2026-10-12 00:00:00' });
  });
  it('honours a Sunday start', () => {
    expect(weekWindow('2026-10-11', 'UTC', 0)).toEqual({ from: '2026-10-11 00:00:00', to: '2026-10-18 00:00:00' });
  });
});

describe('resolveTimeZone', () => {
  it('falls back to the product default for an unknown zone', () => {
    expect(resolveTimeZone('Not/AZone')).toBe('Europe/Madrid');
    expect(resolveTimeZone('Europe/London')).toBe('Europe/London');
  });
});

describe('homeAccess', () => {
  it('follows the module matrix', () => {
    expect(homeAccess('admin', false)).toEqual({ members: true, classes: true, payments: true });
    expect(homeAccess('accountant', false)).toEqual({ members: false, classes: false, payments: true });
    expect(homeAccess('trainer_performance', false).payments).toBe(false);
    expect(homeAccess('front_desk', false).members).toBe(true);
    expect(homeAccess('nutritionist', true)).toEqual({ members: true, classes: true, payments: true });
  });
});

describe('visibleTasks', () => {
  it('hides zero-count tasks', () => {
    const t = visibleTasks([
      { key: 'events_without_space', count: 0 },
      { key: 'events_without_trainer', count: 2 },
    ]);
    expect(t.map((x) => x.key)).toEqual(['events_without_trainer']);
  });
});

describe('route wiring', () => {
  const app = readFileSync(join(__dirname, '..', 'app.ts'), 'utf-8');
  const router = readFileSync(join(__dirname, '..', 'api', 'home-dashboard.ts'), 'utf-8');
  it('is mounted behind auth and tenant context', () => {
    expect(app).toMatch(/app\.use\('\/dashboard', requireAuth\(\), tenantContext, homeDashboardRouter\)/);
  });
  it('scopes every query by gym and gates sections through homeAccess', () => {
    expect(router).toContain('homeAccess(role, isSuperadmin)');
    expect(router).not.toMatch(/LIMIT \?/);
  });
});

describe('pendingPaymentEventStatus (#3569)', () => {
  const today = '2026-11-29';
  const base = {
    billing_event_id: 1, member_id: 1, event_type: 'recurring_payment', latest_tx_status: null as string | null,
    is_scheduled: 0, overdue: 0, cancelled: 0, billing_date: '2026-11-20', created_at: '2026-11-01T00:00:00Z',
    attempt_count: 1, amount: '10.00',
  };
  it('lists a due failed, pending or overdue event', () => {
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'failed' }, today)).toBe('failed');
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'expired' }, today)).toBe('failed');
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'pending' }, today)).toBe('pending');
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'failed', overdue: 1 }, today)).toBe('overdue');
    expect(pendingPaymentEventStatus({ ...base, event_type: 'failed_billing' }, today)).toBe('failed');
    // A due persisted obligation nobody attempted is overdue, marked or not.
    expect(pendingPaymentEventStatus({ ...base, is_scheduled: 1, attempt_count: 0 }, today)).toBe('overdue');
    expect(pendingPaymentEventStatus({ ...base, is_scheduled: 1, billing_date: today }, today)).toBe('overdue');
  });
  it('excludes paid, cancelled, waived, non-obligation and future-due events', () => {
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'completed' }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'failed', cancelled: 1 }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, event_type: 'waived_billing' }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, event_type: 'product_purchase', latest_tx_status: 'failed' }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, is_scheduled: 1, billing_date: '2026-12-01' }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'pending', billing_date: '2026-12-01' }, today)).toBeNull();
    expect(pendingPaymentEventStatus({ ...base, latest_tx_status: 'completed', overdue: 1 }, today)).toBeNull();
  });
});

describe('groupPendingPaymentEvents (#1466, #3569)', () => {
  it('counts a member once, keeps each event, sums their amounts and leads with the most overdue', () => {
    const row = (id: number, member: number | null, amount: string | number, due: string, status: string | null = 'failed') => ({
      billing_event_id: id, member_id: member, event_type: 'recurring_payment', latest_tx_status: status,
      is_scheduled: 0, overdue: 0, cancelled: 0, billing_date: due, created_at: due, attempt_count: 2, amount,
    });
    const g = groupPendingPaymentEvents([
      row(10, 2, '10.10', '2026-10-05'),
      row(11, 1, 20, '2026-10-01', 'pending'),
      row(12, 2, 5.2, '2026-09-20'),
      row(13, 2, 99, '2026-09-10', 'completed'),
      row(14, null, 99, '2026-09-01'),
    ], '2026-11-29');
    expect(g.map((x) => x.member_id)).toEqual([2, 1]);
    expect(g[0].outstanding_amount).toBe(15.3);
    expect(g[0].oldest_due).toBe('2026-09-20');
    expect(g[0].events).toEqual([
      { billing_event_id: 12, status: 'failed', billing_date: '2026-09-20', attempt_count: 2, amount: 5.2 },
      { billing_event_id: 10, status: 'failed', billing_date: '2026-10-05', attempt_count: 2, amount: 10.1 },
    ]);
    expect(g[1].events[0].status).toBe('pending');
  });
});

describe('completedWeekWindows (#1754)', () => {
  it('is the four complete Monday–Sunday gym-local weeks before this one, oldest first', () => {
    // 2026-10-14 is a Wednesday; this week starts Mon 2026-10-12.
    const w = completedWeekWindows('2026-10-14', 'Europe/Madrid', 4);
    expect(w).toHaveLength(4);
    expect(w[3]).toEqual({ from: '2026-10-04 22:00:00', to: '2026-10-11 22:00:00' });
    expect(w[0].from).toBe('2026-09-13 22:00:00');
    expect(w[0].to).toBe(w[1].from);
  });
  it('treats a Monday as the start of the current week', () => {
    const w = completedWeekWindows('2026-10-12', 'UTC', 1);
    expect(w[0]).toEqual({ from: '2026-10-05 00:00:00', to: '2026-10-12 00:00:00' });
  });
});

describe('attendanceKpis (#1754)', () => {
  const weeks = completedWeekWindows('2026-10-14', 'UTC', 4);
  const inWeek = (i: number) => weeks[i].from;
  it('needs an attendance in every week and averages over active members', () => {
    const att = [
      ...[0, 1, 2, 3].map((i) => ({ member_id: 1, at: inWeek(i) })),
      ...[0, 1, 2].map((i) => ({ member_id: 2, at: inWeek(i) })),
      { member_id: 2, at: inWeek(0) },
      { member_id: 3, at: '2000-01-01 00:00:00' },
    ];
    const k = attendanceKpis(att, weeks, 10);
    expect(k.top_trainers).toBe(1);
    expect(k.average_classes_per_member_per_week).toBe(0.20); // 8 / 10 / 4
  });
  it('handles no data and no members without dividing by zero', () => {
    expect(attendanceKpis([], weeks, 0)).toEqual({ top_trainers: 0, average_classes_per_member_per_week: 0, weeks: 4 });
  });
});

describe('unpaidMandatoryStatus (#3186)', () => {
  const today = '2026-11-22';
  const row = (over: Partial<Parameters<typeof unpaidMandatoryStatus>[0]> = {}) => ({
    event_type: 'charge_created', latest_tx_status: null, is_scheduled: 1, billing_date: today, cancelled: false, ...over,
  });
  it('reads a rejected or expired attempt as failed and one in flight as pending', () => {
    expect(unpaidMandatoryStatus(row({ latest_tx_status: 'failed' }), today)).toBe('failed');
    expect(unpaidMandatoryStatus(row({ latest_tx_status: 'expired' }), today)).toBe('failed');
    expect(unpaidMandatoryStatus(row({ latest_tx_status: 'pending' }), today)).toBe('pending');
    expect(unpaidMandatoryStatus(row({ event_type: 'failed_billing', is_scheduled: 0 }), today)).toBe('failed');
  });
  it('flags a due obligation with no attempt, never a future one', () => {
    expect(unpaidMandatoryStatus(row({ billing_date: '2026-11-01' }), today)).toBe('overdue');
    expect(unpaidMandatoryStatus(row({ billing_date: today }), today)).toBe('overdue');
    expect(unpaidMandatoryStatus(row({ billing_date: '2026-11-23' }), today)).toBeNull();
    expect(unpaidMandatoryStatus(row({ billing_date: null }), today)).toBeNull();
  });
  it('ignores paid, cancelled, waived and non-obligation events', () => {
    expect(unpaidMandatoryStatus(row({ latest_tx_status: 'completed' }), today)).toBeNull();
    expect(unpaidMandatoryStatus(row({ latest_tx_status: 'failed', cancelled: true }), today)).toBeNull();
    expect(unpaidMandatoryStatus(row({ event_type: 'waived_billing', is_scheduled: 0 }), today)).toBeNull();
    expect(unpaidMandatoryStatus(row({ event_type: 'product_purchase', latest_tx_status: 'failed' }), today)).toBeNull();
  });
});
