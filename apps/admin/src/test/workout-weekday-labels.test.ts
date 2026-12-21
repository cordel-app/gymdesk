import { describe, expect, it } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';

// #4662 — `scheduled_weekday` stores 0=Monday … 6=Sunday, which is also what
// the API counts and the Members App filters on. The labels the Admin selectors
// show must follow that numbering (#1966), or a workout picked as "Friday"
// (stored 4) appears on another day in the Members App. Nutrition has the same
// Monday-first numbering but its own labels (#4661, `nutrition-weekday-labels.test.ts`).
const EXPECTED: Record<string, string[]> = {
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  es: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'],
  ca: ['Dilluns', 'Dimarts', 'Dimecres', 'Dijous', 'Divendres', 'Dissabte', 'Diumenge'],
};

describe('workouts.weekday_N labels are Monday-first (#4662)', () => {
  for (const [locale, messages] of Object.entries({ en, es, ca })) {
    it(`${locale}: weekday_0 is Monday, weekday_4 is Friday and weekday_6 is Sunday`, () => {
      const w = (messages as unknown as { workouts: Record<string, string> }).workouts;
      expect([0, 1, 2, 3, 4, 5, 6].map((d) => w[`weekday_${d}`])).toEqual(EXPECTED[locale]);
    });
  }
});
