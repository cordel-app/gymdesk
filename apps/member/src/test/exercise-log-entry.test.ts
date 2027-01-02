import { describe, expect, it } from 'vitest';
import en from '../../locales/base/en.json';
import {
  emptyEntry, entryBody, entryFields, entryInputMode, entryText, entryValues, fieldInvalid, isRepeatOfSave, logEntries, metricsIn,
  nextEntry, pendingSave, setRange, setsIn, typeInEntry, type EntryField, type LoggedEntry,
} from '../lib/exerciseLogEntry';

const STRENGTH = ['weight', 'repetitions'];
const ALL = ['weight', 'repetitions', 'distance', 'duration', 'pace', 'speed', 'calories', 'rpe', 'rest_time'];
const type = (field: EntryField, text: string) =>
  [...text].reduce((d, _c, i) => typeInEntry(d, field, text.slice(0, i + 1)), { ...emptyEntry(), [field]: '' })[field];
/** The English copy, enough of ICU for `sets_entry`. */
const t = (key: string, v?: Record<string, string | number>): string => {
  const sets = v?.count === 1 ? '1 set' : `${v?.count} sets`;
  if (key === 'training.sets_entry') return `${sets} × ${v!.values}`;
  if (key === 'progress.sets_count') return sets;
  return key.split('.').reduce((o: any, k) => o[k], en) as unknown as string;
};

// #4898 — the form shows the metrics the exercise records, and only those.
describe('the fields of an entry', () => {
  it('is the one metric of a weight-only exercise, and Series whatever it records', () => {
    expect(entryFields(['weight'])).toEqual(['weight', 'series']);
    expect(entryFields([])).toEqual(['series']);
  });
  it('is weight, reps and series for a strength exercise (#4720), series starting at 3', () => {
    expect(entryFields(STRENGTH)).toEqual(['weight', 'repetitions', 'series']);
    expect(emptyEntry().series).toBe('3');
  });
  it('covers every configurable metric, each with a keypad that can type it', () => {
    expect(entryFields(ALL)).toEqual([...ALL, 'series']);
    expect(entryInputMode('weight')).toBe('decimal');
    expect(entryInputMode('repetitions')).toBe('numeric');
    expect(entryInputMode('pace')).toBe('text');
  });
});

describe('what an entry saves', () => {
  it('is one record carrying the set count, never one per set', () => {
    expect(entryBody({ weight: '50', repetitions: '10', series: '3' }, STRENGTH)).toEqual({ sets: [{ weight: 50, reps: 10, set_count: 3 }] });
    expect(entryBody({ repetitions: '10', series: '5' }, STRENGTH)).toEqual({ sets: [{ reps: 10, set_count: 5 }] });
  });
  it('never carries a metric the exercise does not record, and keeps the series without reps', () => {
    expect(entryBody({ weight: '50', repetitions: '10', series: '3' }, ['weight'])).toEqual({ sets: [{ weight: 50, set_count: 3 }] });
  });
  it('carries every metric in the unit the API stores', () => {
    expect(entryBody({
      weight: '52,5', repetitions: '10', distance: '1500.5', duration: '90', pace: '5:30', speed: '10,9', calories: '120', rpe: '7,5', rest_time: '60', series: '2',
    }, ALL)).toEqual({
      duration_seconds: 90,
      sets: [{ weight: 52.5, reps: 10, distance_meters: 1500.5, pace_seconds: 330, speed_kmh: 10.9, calories: 120, rpe: 7.5, rest_seconds: 60, set_count: 2 }],
    });
  });
  it.each(['', '0', '00', '100'])('nothing with series %j', (series) => {
    expect(entryBody({ weight: '50', repetitions: '10', series }, STRENGTH)).toBeNull();
  });
  it('no metric is mandatory, and an empty one is left out rather than sent as 0', () => {
    expect(entryBody({ weight: '50', repetitions: '', series: '3' }, STRENGTH)).toEqual({ sets: [{ weight: 50, set_count: 3 }] });
    expect(entryBody({ weight: '0', series: '3' }, STRENGTH)).toEqual({ sets: [{ weight: 0, set_count: 3 }] });
    expect(entryBody(emptyEntry(), ['weight', 'distance'])).toEqual({ sets: [{ set_count: 3 }] });
    expect(entryBody(emptyEntry(), [])).toEqual({ sets: [{ set_count: 3 }] });
  });
  it('nothing while a field holds an unfinished or out-of-range value', () => {
    for (const [field, value] of [['pace', '5:'], ['pace', '5:3'], ['rpe', '11'], ['rpe', '0'], ['weight', ',']] as const) {
      expect(fieldInvalid({ [field]: value }, field), `${field} ${value}`).toBe(true);
      expect(entryBody({ ...emptyEntry(), [field]: value }, [field])).toBeNull();
    }
    expect(fieldInvalid({}, 'weight')).toBe(false);
  });
});

describe('typing', () => {
  it('takes a decimal weight with either separator and only digits elsewhere', () => {
    const draft = emptyEntry();
    expect(typeInEntry(draft, 'weight', '5a')).toBe(draft);
    expect(typeInEntry(draft, 'repetitions', '1.5')).toBe(draft);
    expect(typeInEntry(draft, 'series', '-1')).toBe(draft);
    expect(type('weight', '102,25')).toBe('102,25');
    expect(type('pace', '12:45')).toBe('12:45');
  });
});

describe('the key of a save', () => {
  it('is kept when the same save is repeated and changes with the entry', () => {
    let n = 0;
    const key = () => `key-${(n += 1)}`;
    const first = pendingSave(null, { weight: 50 }, key);
    expect(pendingSave(first, { weight: 50 }, key).key).toBe('key-1');
    expect(pendingSave(first, { weight: 55 }, key).key).toBe('key-2');
    expect(pendingSave(null, { weight: 50 }, key).key).toBe('key-3');
  });
});

describe('the form after a save', () => {
  it('keeps the series used and clears the metrics', () => {
    expect(nextEntry({ weight: '50', repetitions: '10', series: '5' })).toEqual({ series: '5' });
  });
  it('takes the second click of a double click as the same save, not as an empty entry', () => {
    expect(isRepeatOfSave(null, 1000)).toBe(false);
    expect(isRepeatOfSave(1000, 1200)).toBe(true);
    expect(isRepeatOfSave(1000, 2500)).toBe(false);
  });
});

describe('reading an entry', () => {
  it('reads a grouped record as its sets and an older one as a single set', () => {
    const grouped = { set_number: 1, set_count: 3, weight: '50.00', reps: 10 };
    const legacy: LoggedEntry = { set_number: 4, weight: null, reps: 8 };
    expect([setsIn(grouped), setRange(grouped), entryValues(grouped, t)]).toEqual([3, '1–3', '50 kg × 10 reps']);
    expect([setsIn(legacy), setRange(legacy), entryValues(legacy, t)]).toEqual([1, '4', '8 reps']);
    expect(entryText(grouped, t)).toBe('3 sets × 50 kg × 10 reps');
  });
  it('shows every metric it holds with its unit and its series, and never a 0 for an empty one', () => {
    expect(entryText({ set_number: 1, distance_meters: 1500, pace_seconds: 305, rpe: 7.5 }, t)).toBe('1 set × 1.500 m · 5:05 min/km · RPE 7,5');
    expect(entryText({ set_number: 1, weight: 0 }, t)).toBe('1 set × 0 kg');
    expect(entryText({ set_number: 1, set_count: 3, weight: null, reps: null }, t)).toBe('3 sets');
  });
  it('shows a log’s own duration once', () => {
    expect(logEntries({ duration_seconds: 60, sets: null })).toEqual([{ set_number: 1, duration_seconds: 60 }]);
    expect(logEntries({ duration_seconds: 60, sets: [{ set_number: 1, reps: 5 }, { set_number: 2, reps: 4 }] }))
      .toEqual([{ set_number: 1, reps: 5, duration_seconds: 60 }, { set_number: 2, reps: 4 }]);
    expect(logEntries({ sets: null })).toEqual([]);
  });
  it('gives a table the columns its entries hold', () => {
    expect(metricsIn([{ set_number: 1, weight: 50, reps: null }]).map((m) => m.slug)).toEqual(['weight']);
    expect(metricsIn([]).map((m) => m.slug)).toEqual(['weight', 'repetitions']);
  });
});
