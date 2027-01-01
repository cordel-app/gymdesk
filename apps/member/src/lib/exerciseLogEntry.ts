// #4720, #4898 — the entry form of an exercise log: which fields an exercise's recorded metrics
// give it, what the member may type, when it can be saved and the one record it becomes. No JSX.
//
// One entry is one `sets` row whose `set_count` says how many identical sets it stands for; it
// is never expanded into one row per set. Which metrics an exercise records is the API's answer
// (`GET /me/exercise-logs/entry-form`), never decided here.
import { DEFAULT_GYM_FORMAT, formatGymNumber, type GymFormatSettings } from './gymFormat';

export type MetricSlug =
  | 'weight' | 'repetitions' | 'distance' | 'duration' | 'pace' | 'speed' | 'calories' | 'rpe' | 'rest_time';
export type EntryField = MetricSlug | 'series';
export type EntryDraft = Partial<Record<EntryField, string>>;

interface MetricDisplay {
  slug: MetricSlug;
  /** The API's name for the value (`domain/exerciseMetrics.ts`). */
  field: 'weight' | 'reps' | 'distance_meters' | 'duration_seconds' | 'pace_seconds' | 'speed_kmh' | 'calories' | 'rpe' | 'rest_seconds';
  /** Full locale keys. RPE has no unit. */
  labelKey: string;
  unitKey: string | null;
  partial: RegExp;
  min: number;
  max: number;
}

const digits = (n: number) => new RegExp(`^\\d{0,${n}}$`);
const decimal = (n: number) => new RegExp(`^\\d{0,${n}}([.,]\\d{0,2})?$`);

/** In the order they are shown. */
export const ENTRY_METRICS: readonly MetricDisplay[] = [
  { slug: 'weight', field: 'weight', labelKey: 'training.weight', unitKey: 'progress.unit_kg', partial: decimal(4), min: 0, max: 9999.99 },
  { slug: 'repetitions', field: 'reps', labelKey: 'training.reps', unitKey: 'progress.unit_reps', partial: digits(4), min: 0, max: 9999 },
  { slug: 'distance', field: 'distance_meters', labelKey: 'training.distance', unitKey: 'progress.unit_meters', partial: decimal(6), min: 0, max: 999999.99 },
  { slug: 'duration', field: 'duration_seconds', labelKey: 'training.duration', unitKey: 'progress.unit_seconds', partial: digits(5), min: 0, max: 86400 },
  { slug: 'pace', field: 'pace_seconds', labelKey: 'training.pace', unitKey: 'progress.unit_pace', partial: /^\d{0,2}(:([0-5]\d?)?)?$/, min: 0, max: 5999 },
  { slug: 'speed', field: 'speed_kmh', labelKey: 'training.speed', unitKey: 'progress.unit_speed', partial: decimal(3), min: 0, max: 999.99 },
  { slug: 'calories', field: 'calories', labelKey: 'training.calories', unitKey: 'progress.unit_calories', partial: digits(4), min: 0, max: 9999 },
  { slug: 'rpe', field: 'rpe', labelKey: 'training.rpe', unitKey: null, partial: /^\d{0,2}([.,]\d?)?$/, min: 1, max: 10 },
  { slug: 'rest_time', field: 'rest_seconds', labelKey: 'training.rest_time', unitKey: 'progress.unit_seconds', partial: digits(4), min: 0, max: 5999 },
];

const metric = (slug: string) => ENTRY_METRICS.find((m) => m.slug === slug);

/** The API's bound (`SET_COUNT_MAX` in `api/src/domain/exerciseSetCount.ts`). */
export const SERIES_MAX = 99;

/**
 * The form's fields: the exercise's recorded metrics, then Series. Series is not a metric (it is
 * how many identical sets the entry stands for), so it is always there, alone when the exercise
 * records none.
 */
export function entryFields(recorded: readonly string[]): EntryField[] {
  return [...ENTRY_METRICS.filter((m) => recorded.includes(m.slug)).map((m) => m.slug), 'series'];
}

/** A field's label key, and the key of the unit shown beside it (reps and series need none). */
export function entryLabel(field: EntryField): { labelKey: string; unitKey: string | null } {
  if (field === 'series') return { labelKey: 'training.series_count', unitKey: null };
  const m = metric(field)!;
  return { labelKey: m.labelKey, unitKey: field === 'repetitions' ? null : m.unitKey };
}

export const emptyEntry = (): EntryDraft => ({ series: '3' });

/** The form after a save: the metrics empty, the series the member last used. */
export const nextEntry = (saved: EntryDraft): EntryDraft => ({ series: saved.series });

/** How long after a save a click or Enter still belongs to it: the cleared form could be saved empty. */
const SAVE_REPEAT_MS = 800;
export const isRepeatOfSave = (savedAt: number | null, now: number): boolean => savedAt !== null && now - savedAt < SAVE_REPEAT_MS;

/**
 * The field's keypad. The input stays `type="text"`: a number input opens iOS's
 * punctuation keyboard and drops a comma decimal, which is what a Spanish or Catalan
 * keypad types. Pace is typed `5:30`, and no numeric keypad has a colon.
 */
export function entryInputMode(field: EntryField): 'decimal' | 'numeric' | 'text' {
  if (field === 'pace') return 'text';
  return ['weight', 'distance', 'speed', 'rpe'].includes(field) ? 'decimal' : 'numeric';
}

/** What the draft holds after typing `next`: a character the field does not take leaves it as it was. */
export function typeInEntry(draft: EntryDraft, field: EntryField, next: string): EntryDraft {
  const pattern = field === 'series' ? digits(2) : metric(field)!.partial;
  return pattern.test(next) ? { ...draft, [field]: next } : draft;
}

export function seriesValid(series: string | undefined): boolean {
  return /^\d+$/.test(series ?? '') && Number(series) >= 1 && Number(series) <= SERIES_MAX;
}

/** The value typed: `null` for an empty field, `undefined` for one that is not a value it takes. */
function typedValue(m: MetricDisplay, text: string | undefined): number | null | undefined {
  if (!text) return null;
  if (m.slug === 'pace') {
    const [, min, sec] = /^(\d{1,2})(?::(\d{2}))?$/.exec(text) ?? [];
    return min === undefined ? undefined : Number(min) * 60 + Number(sec ?? 0);
  }
  const n = Number(text.replace(',', '.'));
  return /\d/.test(text) && Number.isFinite(n) && n >= m.min && n <= m.max ? n : undefined;
}

/** Whether what a field holds stops the entry being saved (an empty metric does not mark itself). */
export function fieldInvalid(draft: EntryDraft, field: EntryField): boolean {
  return field === 'series' ? !seriesValid(draft.series) : typedValue(metric(field)!, draft[field]) === undefined;
}

export interface EntryBody { duration_seconds?: number; sets: [Record<string, number>] }

/**
 * What saving sends, or `null` while a field holds no valid value. No metric is mandatory: an
 * empty one is left out, which the API stores as NULL.
 */
export function entryBody(draft: EntryDraft, recorded: readonly string[]): EntryBody | null {
  const fields = entryFields(recorded);
  if (fields.some((f) => fieldInvalid(draft, f))) return null;
  const set: Record<string, number> = { set_count: Number(draft.series) };
  const body: EntryBody = { sets: [set] };
  for (const m of ENTRY_METRICS) {
    const value = fields.includes(m.slug) ? typedValue(m, draft[m.slug]) : null;
    if (value === null || value === undefined) continue;
    if (m.field === 'duration_seconds') body.duration_seconds = value;
    else set[m.field] = value;
  }
  return body;
}

export interface PendingSave { body: string; key: string }

/**
 * The key a save is sent with. Repeating the same save (its answer was lost) keeps the key, so
 * the API stores it once; anything else is a new entry. Forget it once a save is answered.
 */
export function pendingSave(previous: PendingSave | null, body: object, newKey: () => string): PendingSave {
  const text = JSON.stringify(body);
  return previous?.body === text ? previous : { body: text, key: newKey() };
}

type Value = number | string | null;
export type LoggedEntry = { set_number: number; set_count?: number } & Partial<Record<MetricDisplay['field'], Value>>;
export interface LastSession { logged_date: string; entries: LoggedEntry[] }
export interface EntryForm {
  exercise_id: number; recorded_metrics: string[];
  /** The latest session strictly before the form's date. */
  last_session: LastSession | null;
  /** What is already recorded on the form's date, in the order it was. */
  day_entries: LoggedEntry[];
}

/** A log's entries, its own duration shown on the first of them. */
export function logEntries(log: { duration_seconds?: number | null; sets: LoggedEntry[] | null }): LoggedEntry[] {
  const sets = log.sets ?? [];
  if (log.duration_seconds == null) return sets;
  const [first, ...rest] = sets.length > 0 ? sets : [{ set_number: 1 }];
  return [{ ...first, duration_seconds: log.duration_seconds }, ...rest];
}

/** A record from before the count existed is the single set it was written as. */
export function setsIn(entry: Pick<LoggedEntry, 'set_count'>): number {
  return entry.set_count ?? 1;
}

/** One metric's stored value, without its unit; `—` when there is none. */
export function formatMetric(slug: MetricSlug, value: Value | undefined, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return slug === 'pace' ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` : formatGymNumber(n, gym);
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** `50 kg × 10 reps · 60 s`: every metric the entry holds, whatever the exercise records today. */
export function entryValues(entry: LoggedEntry, t: Translate, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  const parts = ENTRY_METRICS.filter((m) => entry[m.field] !== null && entry[m.field] !== undefined).map((m) => {
    const value = formatMetric(m.slug, entry[m.field], gym);
    return { slug: m.slug, text: m.unitKey ? `${value} ${t(m.unitKey)}` : `${t(m.labelKey)} ${value}` };
  });
  if (parts.length === 0) return '—';
  return parts.reduce((text, p, i) => (i === 0 ? p.text
    : `${text}${p.slug === 'repetitions' ? ' × ' : ' · '}${p.text}`), '');
}

/** One entry in a list: how many sets of which values. */
export function entryText(entry: LoggedEntry, t: Translate, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  const count = setsIn(entry);
  const empty = ENTRY_METRICS.every((m) => entry[m.field] === null || entry[m.field] === undefined);
  return empty ? t('progress.sets_count', { count }) : t('training.sets_entry', { count, values: entryValues(entry, t, gym) });
}

/** The metrics a list of entries holds any value of, in display order (the columns of a table). */
export function metricsIn(entries: LoggedEntry[]): readonly MetricDisplay[] {
  const present = ENTRY_METRICS.filter((m) => entries.some((e) => e[m.field] !== null && e[m.field] !== undefined));
  return present.length > 0 ? present : ENTRY_METRICS.slice(0, 2);
}

/** The set numbers an entry covers in its day: `4`, or `1–3` for three identical sets. */
export function setRange(entry: Pick<LoggedEntry, 'set_number' | 'set_count'>): string {
  const count = setsIn(entry);
  return count > 1 ? `${entry.set_number}–${entry.set_number + count - 1}` : String(entry.set_number);
}
