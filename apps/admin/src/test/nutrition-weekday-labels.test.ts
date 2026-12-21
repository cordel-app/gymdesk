import { describe, expect, it } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import { NUTRITION_WEEKDAYS, nutritionWeekdayLabelKey } from '../app/[locale]/nutrition/nutrition-plan-templates/nutritionWeekday';

// #4661 — a Nutrition day stores 0=Monday … 6=Sunday and 7 = "All Days" (the
// API and the Members App's `mondayIndex`). The Admin's Nutrition tree used the
// Sunday-first `workouts.weekday_N` labels, so a day stored as Monday read
// "Sunday" in the Admin while the Members App showed its meals on Monday.
const EXPECTED: Record<string, string[]> = {
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'All Days'],
  es: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo', 'Todos los días'],
  ca: ['Dilluns', 'Dimarts', 'Dimecres', 'Dijous', 'Divendres', 'Dissabte', 'Diumenge', 'Tots els dies'],
};

function label(messages: unknown, key: string): string | undefined {
  return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages) as string | undefined;
}

describe('Nutrition weekday labels (#4661)', () => {
  it('offers Monday … Sunday, then All Days', () => {
    expect([...NUTRITION_WEEKDAYS]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  for (const [locale, messages] of Object.entries({ en, es, ca })) {
    it(`${locale}: weekday 0 is Monday, 6 is Sunday and 7 is All Days`, () => {
      expect(NUTRITION_WEEKDAYS.map((d) => label(messages, nutritionWeekdayLabelKey(d)))).toEqual(EXPECTED[locale]);
    });
  }

  it('labels each stored value with the calendar weekday the Members App shows it on', () => {
    // 2026-12-21 is a Monday; Monday-first index i is that date plus i days.
    for (let i = 0; i <= 6; i++) {
      const date = new Date(Date.UTC(2026, 11, 21 + i));
      const name = date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
      expect(label(en, nutritionWeekdayLabelKey(i))).toBe(name);
    }
  });

  it('does not use the Sunday-first Workouts labels', () => {
    expect(nutritionWeekdayLabelKey(0)).not.toMatch(/^workouts\./);
  });
});
