// #4186: the Admin Calendar's month name and weekday labels follow the Admin
// language — the locale the staff member's session is in (`useLocale()`,
// the URL's first segment), never the browser's or the Members App's.
//
// FullCalendar formats its title and day headers with `Intl` in the locale it
// is given; the locale objects below also carry its own small strings (all-day,
// "+N more", no events). They are only labels: the page still sets `firstDay`,
// the time formats and `buttonText` itself, and explicit options outrank a
// locale's, so nothing about dates, the week start or scheduling moves.
import type { LocaleInput } from '@fullcalendar/core';
import caLocale from '@fullcalendar/core/locales/ca';
import esLocale from '@fullcalendar/core/locales/es';

const CALENDAR_LOCALES: Record<string, LocaleInput> = {
  ca: caLocale,
  es: esLocale,
};

/** The FullCalendar locale for an Admin locale; English (FullCalendar's own) otherwise. */
export function calendarLocale(locale: string): LocaleInput | 'en' {
  return CALENDAR_LOCALES[locale] ?? 'en';
}
