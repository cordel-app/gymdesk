// #4720 — the entry row of an exercise log (Weight, Reps, Series): what the member may
// type, when it can be registered and the one record it becomes. No JSX.
//
// One Register is one `sets` entry whose `set_count` says how many identical sets it
// stands for; it is never expanded into one entry per set.
import { DEFAULT_GYM_FORMAT, formatGymNumber, type GymFormatSettings } from './gymFormat';

export type EntryField = 'weight' | 'reps' | 'series';
export interface EntryDraft { weight: string; reps: string; series: string }

/** The fields in the order they are shown, with their `training.*` label key. */
export const ENTRY_FIELDS: ReadonlyArray<readonly [EntryField, string]> = [
  ['weight', 'weight'], ['reps', 'reps'], ['series', 'series_count'],
];

/** The API's bound (`SET_COUNT_MAX` in `api/src/domain/exerciseSetCount.ts`). */
export const SERIES_MAX = 99;

export const emptyEntry = (): EntryDraft => ({ weight: '', reps: '', series: '3' });

/**
 * The field's keypad. The input stays `type="text"`: a number input opens iOS's
 * punctuation keyboard and drops a comma decimal, which is what a Spanish or Catalan
 * keypad types.
 */
export const ENTRY_INPUT_MODE: Record<EntryField, 'decimal' | 'numeric'> = {
  weight: 'decimal', reps: 'numeric', series: 'numeric',
};

const PARTIAL: Record<EntryField, RegExp> = { weight: /^\d{0,4}([.,]\d{0,2})?$/, reps: /^\d{0,4}$/, series: /^\d{0,2}$/ };

/** What the field holds after typing `next`: a character it does not take leaves it as it was. */
export function typeInEntry(draft: EntryDraft, field: EntryField, next: string): EntryDraft {
  return PARTIAL[field].test(next) ? { ...draft, [field]: next } : draft;
}

export function seriesValid(series: string): boolean {
  return /^\d+$/.test(series) && Number(series) >= 1 && Number(series) <= SERIES_MAX;
}

export interface EntrySet { weight: number | null; reps: number; set_count: number }

/** The record the row registers, or `null` while it cannot be registered (no reps, no valid series). */
export function entrySet(draft: EntryDraft): EntrySet | null {
  if (!/^\d+$/.test(draft.reps) || !seriesValid(draft.series)) return null;
  const weight = Number.parseFloat(draft.weight.replace(',', '.'));
  return { weight: Number.isFinite(weight) ? weight : null, reps: Number(draft.reps), set_count: Number(draft.series) };
}

export interface LoggedEntry { set_number: number; set_count?: number; weight: number | string | null; reps: number | null }

/** A record from before the count existed is the single set it was written as. */
export function setsIn(entry: Pick<LoggedEntry, 'set_count'>): number {
  return entry.set_count ?? 1;
}

/** `50 kg × 10 reps`, the values one entry holds for each of its sets. */
export function entryValues(entry: LoggedEntry, units: { kg: string; reps: string }, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  const weight = entry.weight === null ? '—' : `${formatGymNumber(Number(entry.weight), gym)} ${units.kg}`;
  return `${weight} × ${entry.reps === null ? '—' : `${entry.reps} ${units.reps}`}`;
}

/** The set numbers an entry covers in its day: `4`, or `1–3` for three identical sets. */
export function setRange(entry: Pick<LoggedEntry, 'set_number' | 'set_count'>): string {
  const count = setsIn(entry);
  return count > 1 ? `${entry.set_number}–${entry.set_number + count - 1}` : String(entry.set_number);
}
