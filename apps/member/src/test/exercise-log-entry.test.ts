import { describe, expect, it } from 'vitest';
import {
  ENTRY_FIELDS, ENTRY_INPUT_MODE, emptyEntry, entrySet, entryValues, setRange, setsIn, typeInEntry, type EntryField, type LoggedEntry,
} from '../lib/exerciseLogEntry';

const type = (field: EntryField, text: string) =>
  [...text].reduce((d, _c, i) => typeInEntry(d, field, text.slice(0, i + 1)), { ...emptyEntry(), [field]: '' })[field];

// #4720 — the Weight / Reps / Series entry row.
describe('exercise log entry', () => {
  it('starts at three series, shown to the right of reps, each with a numeric keypad', () => {
    expect(emptyEntry()).toEqual({ weight: '', reps: '', series: '3' });
    expect(ENTRY_FIELDS.map(([f]) => f)).toEqual(['weight', 'reps', 'series']);
    expect(ENTRY_INPUT_MODE).toEqual({ weight: 'decimal', reps: 'numeric', series: 'numeric' });
  });

  it('is one record carrying the set count, never one per set', () => {
    expect(entrySet({ weight: '50', reps: '10', series: '3' })).toEqual({ weight: 50, reps: 10, set_count: 3 });
    expect(entrySet({ weight: '', reps: '10', series: '5' })).toEqual({ weight: null, reps: 10, set_count: 5 });
  });

  it('takes a decimal weight with either separator and only digits elsewhere', () => {
    expect(entrySet({ weight: '52,5', reps: '10', series: '3' })?.weight).toBe(52.5);
    expect(entrySet({ weight: '52.5', reps: '10', series: '3' })?.weight).toBe(52.5);
    const draft = emptyEntry();
    expect(typeInEntry(draft, 'weight', '5a')).toBe(draft);
    expect(typeInEntry(draft, 'reps', '1.5')).toBe(draft);
    expect(typeInEntry(draft, 'series', '-1')).toBe(draft);
    expect(typeInEntry(draft, 'series', '2.5')).toBe(draft);
    expect(type('weight', '102,25')).toBe('102,25');
  });

  it.each(['', '0', '00', '-1', '2.5', '100'])('cannot be registered with series %j', (series) => {
    expect(entrySet({ weight: '50', reps: '10', series })).toBeNull();
  });
  it('cannot be registered without reps', () => {
    expect(entrySet({ weight: '50', reps: '', series: '3' })).toBeNull();
  });

  it('reads a grouped record as its sets and an older one as a single set', () => {
    const units = { kg: 'kg', reps: 'reps' };
    const grouped = { set_number: 1, set_count: 3, weight: '50.00', reps: 10 };
    const legacy: LoggedEntry = { set_number: 4, weight: null, reps: 8 };
    expect([setsIn(grouped), setRange(grouped), entryValues(grouped, units)]).toEqual([3, '1–3', '50 kg × 10 reps']);
    expect([setsIn(legacy), setRange(legacy), entryValues(legacy, units)]).toEqual([1, '4', '— × 8 reps']);
  });
});
