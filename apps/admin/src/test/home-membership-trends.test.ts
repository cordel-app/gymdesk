import { describe, it, expect } from 'vitest';
import { membershipTrendChart, trendMonthLabel } from '../lib/homeDashboard';

describe('#4281 — the New members chart', () => {
  const labels = {
    registrations: 'New registrations', departures: 'Cancellations', active: 'Active members',
    registrationsTip: (c: string) => `${c} registered`,
    departuresTip: (c: string) => `${c} left`,
    activeTip: (c: string, d: string) => `${c} active on ${d}`,
  };
  const chart = membershipTrendChart(
    [
      { month: '2026-11', registrations: 3, departures: 1, active_on: '2026-11-30', active_members: 20 },
      { month: '2026-12', registrations: 2, departures: 0, active_on: '2026-12-11', active_members: 22 },
    ],
    labels,
    { month: (m) => trendMonthLabel(m, 'DD/MM/YYYY'), number: String, date: (d) => d },
  );

  it('draws registrations in the primary palette colour and departures in the secondary colour', () => {
    expect(chart.groups[0]).toMatchObject({ id: 'registrations', colorIndex: 0 });
    expect(chart.groups[1]).toMatchObject({ id: 'departures', appearance: 'secondary' });
    expect(chart.groups[0].bars.map((b) => b.value)).toEqual([3, 2]);
    expect(chart.groups[1].bars.map((b) => b.category)).toEqual(['11/2026', '12/2026']);
  });

  it('puts each point\'s day and its active count in the line\'s tooltip', () => {
    expect(chart.line.colorIndex).toBe(1);
    expect(chart.line.points[1]).toMatchObject({ value: 22, valueLabel: '22 active on 2026-12-11' });
  });

  it('labels a month in the gym\'s date order', () => {
    expect(trendMonthLabel('2026-03', 'YYYY-MM-DD')).toBe('2026-03');
    expect(trendMonthLabel('2026-03', 'MM/DD/YYYY')).toBe('03/2026');
  });
});
