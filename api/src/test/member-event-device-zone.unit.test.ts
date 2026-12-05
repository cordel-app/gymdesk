import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { deviceTimeZone, eventDayKey, eventFormatSettings } from '../../../apps/member/src/lib/deviceTimeZone';
import { DEFAULT_GYM_FORMAT, formatGymDate, formatGymDateTime, formatGymTime } from '../../../apps/member/src/lib/gymFormat';

// #3951 stage 3 — in the Members App an event or booking time is read on the
// member's device clock, written in the gym's date and 12h/24h formats. In the
// API suite because CI runs `npm test` in `api/` only.
const root = join(__dirname, '..', '..', '..', 'apps', 'member', 'src');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const madrid = { ...DEFAULT_GYM_FORMAT, time_zone: 'Europe/Madrid' };
// The ticket's example: an event at 14:00 Madrid on 10 December 2026.
const EVENT = '2026-12-10T13:00:00.000Z';

describe('eventFormatSettings', () => {
  it('reads the same instant on the device clock, whatever the gym zone', () => {
    expect(formatGymTime(EVENT, eventFormatSettings(madrid, 'Europe/Madrid'))).toBe('14:00');
    expect(formatGymTime(EVENT, eventFormatSettings(madrid, 'Europe/London'))).toBe('13:00');
    expect(formatGymTime(EVENT, eventFormatSettings(madrid, 'America/New_York'))).toBe('08:00');
  });

  it('keeps the gym date format and 12h/24h preference', () => {
    const gym = { ...madrid, date_format: 'MM/DD/YYYY' as const, time_format: '12h' as const };
    const fmt = eventFormatSettings(gym, 'America/New_York');
    expect(fmt.date_format).toBe('MM/DD/YYYY');
    expect(fmt.time_format).toBe('12h');
    expect(formatGymDate(EVENT, fmt)).toBe('12/10/2026');
    expect(formatGymDateTime(EVENT, fmt)).toMatch(/8:00/);
    expect(formatGymDateTime(EVENT, fmt)).toMatch(/am/i);
  });

  it('moves the date with the device zone around midnight', () => {
    const late = '2026-12-10T23:30:00.000Z'; // 00:30 on the 11th in Madrid
    expect(formatGymDate(late, eventFormatSettings(madrid, 'Europe/Madrid'))).toContain('11');
    expect(formatGymDate(late, eventFormatSettings(madrid, 'America/New_York'))).toContain('10');
  });

  it('follows the zone rules of the event date (DST)', () => {
    const summer = '2026-07-10T12:00:00.000Z';
    expect(formatGymTime(summer, eventFormatSettings(madrid, 'Europe/Madrid'))).toBe('14:00');
    expect(formatGymTime(summer, eventFormatSettings(madrid, 'Europe/London'))).toBe('13:00');
  });

  it('keeps the gym settings when the device zone is unknown', () => {
    expect(eventFormatSettings(madrid, null)).toBe(madrid);
    expect(eventFormatSettings(madrid, '')).toBe(madrid);
    expect(eventFormatSettings(madrid, 'Europe/Madrid')).toBe(madrid);
  });
});

describe('eventDayKey', () => {
  it('is the calendar day in the given zone, not the UTC day', () => {
    const late = '2026-12-10T23:30:00.000Z';
    expect(eventDayKey(late, 'Europe/Madrid')).toBe('2026-12-11');
    expect(eventDayKey(late, 'America/New_York')).toBe('2026-12-10');
    expect(eventDayKey(late, 'UTC')).toBe('2026-12-10');
  });
});

describe('deviceTimeZone', () => {
  it('answers the runtime zone as an IANA name', () => {
    expect(deviceTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('Members App event surfaces read the device zone', () => {
  it.each([
    'app/[locale]/page.tsx',
    'app/[locale]/schedule/page.tsx',
    'app/[locale]/calendar/page.tsx',
    'app/[locale]/notifications/page.tsx',
  ])('%s takes its event format from useEventFormatSettings()', (file) => {
    expect(read(file)).toContain('useEventFormatSettings()');
  });

  it('no event time is formatted with the gym-zone settings on those pages', () => {
    const offenders: string[] = [];
    for (const file of ['app/[locale]/page.tsx', 'app/[locale]/calendar/page.tsx']) {
      for (const line of read(file).split('\n')) {
        if (/formatGym(Date|Time|DateTime)\([^)]*(starts_at|ends_at|booked_on)[^)]*gymFormat\)/.test(line)) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('Home compares booking days on the device clock, never by slicing the ISO string', () => {
    const src = read('app/[locale]/page.tsx');
    expect(src).toContain('eventDayKey(b.starts_at)');
    expect(src).not.toMatch(/starts_at\)?\.slice\(0,\s*10\)/);
  });

  it('the hook resolves the zone after mount, over the gym settings', () => {
    const src = read('lib/useEventFormatSettings.ts');
    expect(src).toContain('useGymFormatSettings()');
    expect(src).toMatch(/useEffect\(\(\) => \{ setZone\(deviceTimeZone\(\)\); \}, \[\]\)/);
  });

  it('the Calendar grid stays in the browser zone (no timeZone override)', () => {
    expect(read('app/[locale]/calendar/page.tsx')).not.toMatch(/<FullCalendar[\s\S]*?\btimeZone=/);
  });
});
