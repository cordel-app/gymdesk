// #4819 — a booking's Calendar shortcut opened the Calendar on today: the page
// read the link from `window.location` while rendering, before a client-side
// navigation commits the URL. The rules a link is followed by are here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { centerFilterHides, linkedEventDay, loadLinkedCalendarEvent, parseCalendarDeepLink } from '@/lib/calendarDeepLink';
import { calendarEventOnDateHref, editClassHref, startClassHref } from '@/lib/homeDashboard';

const linkOf = (href: string) => parseCalendarDeepLink(new URL(href, 'http://x').search);

describe('parseCalendarDeepLink', () => {
  it('reads back every link the app builds', () => {
    expect(linkOf(calendarEventOnDateHref(42, '2027-02-11', 'es'))).toEqual({ create: false, session: 42, edit: false, date: '2027-02-11' });
    expect(linkOf(startClassHref(42, 'en'))).toMatchObject({ session: 42, edit: false, date: null });
    expect(linkOf(editClassHref(42, 'en'))).toMatchObject({ session: 42, edit: true });
    expect(linkOf('/en/calendar?new=1')).toMatchObject({ create: true, session: null });
  });

  it('names no occurrence for a missing or invalid id', () => {
    for (const search of ['', 'session=', 'session=0', 'session=-3', 'session=1.5', 'session=abc']) {
      expect(parseCalendarDeepLink(search).session).toBeNull();
    }
  });
});

describe('linkedEventDay', () => {
  it('is the day in the gym\'s zone, across day, month and year boundaries', () => {
    expect(linkedEventDay({ starts_at: '2027-02-11T17:00:00.000Z' }, 'Europe/Madrid')).toBe('2027-02-11');
    expect(linkedEventDay({ starts_at: '2026-12-31T23:30:00.000Z' }, 'Europe/Madrid')).toBe('2027-01-01');
    expect(linkedEventDay({ starts_at: '2027-03-01T02:00:00.000Z' }, 'America/New_York')).toBe('2027-02-28');
    // Summer time: 22:30Z is already the next day in Madrid.
    expect(linkedEventDay({ starts_at: '2027-07-31T22:30:00.000Z' }, 'Europe/Madrid')).toBe('2027-08-01');
  });

  it('never moves an all-day event through a zone', () => {
    expect(linkedEventDay({ all_day: 1, starts_at: '2027-02-11T00:00:00.000Z' }, 'America/New_York')).toBe('2027-02-11');
  });

  it('is null when there is no usable start', () => {
    expect(linkedEventDay({ starts_at: null }, 'Europe/Madrid')).toBeNull();
    expect(linkedEventDay({ starts_at: 'nonsense' }, 'Europe/Madrid')).toBeNull();
  });
});

describe('loadLinkedCalendarEvent', () => {
  const api = (rows: Record<string, any>) => async (path: string) => {
    if (rows[path]) return rows[path];
    throw Object.assign(new Error('not found'), { status: 404 });
  };

  it('finds an Activity\'s occurrence and a standalone event alike', async () => {
    expect(await loadLinkedCalendarEvent(7, api({ '/class-sessions/7': { id: 7 } }))).toEqual({ kind: 'session', row: { id: 7 } });
    expect(await loadLinkedCalendarEvent(8, api({ '/calendar-events/8': { id: 8 } }))).toEqual({ kind: 'event', row: { id: 8 } });
  });

  it('answers null only for an event that does not exist', async () => {
    expect(await loadLinkedCalendarEvent(9, api({}))).toBeNull();
    const down = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
    await expect(loadLinkedCalendarEvent(9, down)).rejects.toThrow('boom');
  });
});

describe('centerFilterHides', () => {
  it('only for another center\'s occurrence', () => {
    expect(centerFilterHides({ center_id: 2 }, 1)).toBe(true);
    expect(centerFilterHides({ center_id: 1 }, 1)).toBe(false);
    expect(centerFilterHides({ center_id: null }, 1)).toBe(false);
    expect(centerFilterHides({ center_id: 2 }, null)).toBe(false);
  });
});

describe('the Calendar page', () => {
  it('reads its link from the router, never from window.location', () => {
    const page = readFileSync(join(__dirname, '../app/[locale]/calendar/page.tsx'), 'utf8');
    expect(page).toContain('useSearchParams()');
    expect(page).not.toContain('window.location.search');
  });
});
