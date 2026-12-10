// #4153: the Activity card's Duration/Schedule row and the list's default status filter.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CARD_SCHEDULE_LIMIT,
  cardScheduleSummary,
  DEFAULT_ACTIVITY_STATUS_FILTER,
  matchesActivityStatusFilter,
  type CardScheduleRule,
} from '../app/[locale]/activity-types/activityCardSummary';

const weekly = (weekdays: number[], start = '18:00', end = '18:50'): CardScheduleRule => ({
  type: 'weekly', start_date: '2027-01-04', weekday: null, weekdays, ordinal: null, start_time: start, end_time: end,
});

describe('status filter default', () => {
  it('opens on Active', () => {
    expect(DEFAULT_ACTIVITY_STATUS_FILTER).toBe('active');
    expect(matchesActivityStatusFilter('active', DEFAULT_ACTIVITY_STATUS_FILTER)).toBe(true);
    expect(matchesActivityStatusFilter('inactive', DEFAULT_ACTIVITY_STATUS_FILTER)).toBe(false);
  });

  it('can be changed to Inactive or All', () => {
    expect(matchesActivityStatusFilter('inactive', 'inactive')).toBe(true);
    expect(matchesActivityStatusFilter('active', 'inactive')).toBe(false);
    expect(matchesActivityStatusFilter('inactive', '')).toBe(true);
    expect(matchesActivityStatusFilter('active', '')).toBe(true);
  });

  it('is the page\'s initial filter, and Clear still offers every status', () => {
    const page = readFileSync(join(__dirname, '../app/[locale]/activity-types/page.tsx'), 'utf8');
    expect(page).toContain('useState<string>(DEFAULT_ACTIVITY_STATUS_FILTER)');
    expect(page).toContain("setStatusFilter('')");
  });
});

describe('cardScheduleSummary', () => {
  it('omits the Schedule item when nothing is configured', () => {
    expect(cardScheduleSummary([])).toBeNull();
    expect(cardScheduleSummary(undefined)).toBeNull();
  });

  it('spells a weekly rule Monday-first with its times', () => {
    expect(cardScheduleSummary([weekly([0, 3, 1])])).toEqual({
      entries: [{ kind: 'weekly', weekdays: [1, 3, 0], time: '18:00–18:50' }],
      more: 0,
    });
  });

  it('shows the first rules and counts every other configured one', () => {
    const rules = [weekly([1], '19:00', '20:00'), weekly([2], '07:00', '08:00'), weekly([4]), weekly([5]), {
      type: 'one_off', start_date: '2027-02-01', weekday: null, weekdays: null, ordinal: null, start_time: '06:00', end_time: '07:00',
    } as CardScheduleRule];
    const s = cardScheduleSummary(rules)!;
    expect(s.entries).toHaveLength(CARD_SCHEDULE_LIMIT);
    expect(s.entries[0]).toMatchObject({ kind: 'weekly', time: '07:00–08:00' });
    expect(s.more).toBe(rules.length - CARD_SCHEDULE_LIMIT);
  });

  it('keeps a monthly rule\'s ordinal and weekday', () => {
    const s = cardScheduleSummary([{ type: 'monthly', start_date: '2027-01-01', weekday: 2, weekdays: null, ordinal: 'last', start_time: '10:00', end_time: '11:00' }])!;
    expect(s.entries[0]).toEqual({ kind: 'monthly', ordinal: 'last', weekday: 2, time: '10:00–11:00' });
  });
});

describe('the card row', () => {
  const page = readFileSync(join(__dirname, '../app/[locale]/activity-types/page.tsx'), 'utf8');
  it('sits in the Cards view header, before the title, with the class duration', () => {
    const header = page.slice(page.indexOf('function renderCardHeader'));
    expect(header.indexOf('renderCardTimingRow(row)')).toBeGreaterThan(-1);
    expect(header.indexOf('renderCardTimingRow(row)')).toBeLessThan(header.indexOf('{activityName(row)}</div>'));
    expect(page).toContain('<ActivityMetaIcon name="clock" />{`${row.duration_minutes} min`}');
  });
});
