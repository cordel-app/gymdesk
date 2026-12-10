// #4186: the Admin Calendar's month and weekday labels follow the Admin locale.
import { describe, expect, it } from 'vitest';
import { formatDate } from '@fullcalendar/core';
import { calendarLocale } from '../lib/calendarLocale';

const DAY = '2026-12-09T12:00:00Z'; // a Wednesday

function label(locale: string, opts: Record<string, string>): string {
  return formatDate(DAY, { ...opts, timeZone: 'UTC', locale: calendarLocale(locale) } as any).toLowerCase();
}

describe('calendarLocale', () => {
  it('names the month in the staff member\'s language', () => {
    expect(label('es', { month: 'long' })).toContain('diciembre');
    expect(label('ca', { month: 'long' })).toContain('desembre');
    expect(label('en', { month: 'long' })).toContain('december');
  });

  it('names the weekday in the staff member\'s language', () => {
    expect(label('es', { weekday: 'long' })).toContain('miércoles');
    expect(label('ca', { weekday: 'long' })).toContain('dimecres');
    expect(label('en', { weekday: 'long' })).toContain('wednesday');
  });

  it('falls back to English for a locale it has no labels for', () => {
    expect(calendarLocale('fr')).toBe('en');
  });
});
