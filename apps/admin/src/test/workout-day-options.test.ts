import { describe, expect, it } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import { workoutDayBody, workoutDayOptions, workoutDayValue } from '../lib/workoutDay';

// #4719 — the one day selector of Base templates, gym templates and assigned plans.
const translate = (messages: any) => (key: string, values?: Record<string, string | number>) => {
  const text = key.split('.').reduce((o, k) => o?.[k], messages) as string;
  return text.replace(/\{(\w+)\}/g, (_, k) => String(values?.[k]));
};

describe('workout day selector (#4719)', () => {
  it('offers All Days, Monday to Sunday and Day 1 to Day 7', () => {
    expect(workoutDayOptions(translate(en)).map((o) => o.label)).toEqual([
      'All days', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
      'Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7',
    ]);
    expect(workoutDayOptions(translate(es)).at(-1)?.label).toBe('Día 7');
    expect(workoutDayOptions(translate(ca)).at(-1)?.label).toBe('Dia 7');
  });

  it('never confuses a weekday with the numbered day of the same number', () => {
    expect(workoutDayBody('w1')).toEqual({ scheduled_weekday: 1, numbered_day: null });
    expect(workoutDayBody('n1')).toEqual({ scheduled_weekday: null, numbered_day: 1 });
    expect(workoutDayBody('')).toEqual({ scheduled_weekday: null, numbered_day: null });
    for (const { value } of workoutDayOptions(translate(en))) expect(workoutDayValue(workoutDayBody(value))).toBe(value);
  });
});
