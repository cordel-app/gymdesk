/**
 * #1224 — **My Progress**: what a member's exercise history adds up to.
 *
 * Nothing here is stored. `exercise_logs` is the member's history for ever
 * (it is keyed to the exercise, never to a plan, so an expired or deleted plan's
 * logs still count) and every figure is derived on read from it, with
 * `exercise_log_sets` read-only for weight and reps — the only place the Members
 * App writes them. This module is the one place that decides what a day, a
 * best result and the default result type are; `api/src/api/me-progress.ts` is
 * the SQL half.
 *
 * Three of its answers are the rule rather than the implementation.
 *
 * * **A skipped log is not a day exercised.** It is the member saying they did
 *   not do it.
 * * **Result types are never combined.** The best result is read in exactly one
 *   result type; a type the logs hold no data for (distance, pace, speed,
 *   calories, rpe, rest time) is `null` and reads `—`, never 0.
 * * **The default result type is deterministic**: the exercise's only allowed
 *   type, else the first by id. A random pick would make the figure change
 *   between visits.
 */

/** #4720: one stored row, standing for `set_count` identical sets (absent = one, as every older row). */
export interface ProgressSet { set_number: number; set_count?: number; weight: number | null; reps: number | null }

export interface ProgressLog {
  logged_date: string;
  duration_seconds: number | null;
  skipped: boolean;
  sets: ProgressSet[];
}

export interface AllowedResultType { id: number; slug: string }

export type MeasuredSlug = 'weight' | 'repetitions' | 'duration';

export interface BestResult { slug: MeasuredSlug; value: number }

export interface ExerciseProgressDay {
  logged_date: string;
  max_weight: number | null;
  /** The day's value in the exercise's result type; what the chart plots. */
  value: number | null;
  duration_seconds: number | null;
  sets: ProgressSet[];
}

const MEASURED: readonly string[] = ['weight', 'repetitions', 'duration'];

export function isMeasuredSlug(slug: string | null | undefined): slug is MeasuredSlug {
  return !!slug && MEASURED.includes(slug);
}

/** The result type "Best result" is read in; `null` when the exercise allows none. */
export function defaultResultType(allowed: AllowedResultType[]): AllowedResultType | null {
  if (allowed.length === 0) return null;
  return [...allowed].sort((a, b) => a.id - b.id)[0];
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const maxOf = (values: Array<number | null>): number | null => {
  const present = values.filter((v): v is number => v !== null);
  return present.length ? Math.max(...present) : null;
};

/** The performed logs: a skipped one is excluded everywhere. */
export function performedLogs(logs: ProgressLog[]): ProgressLog[] {
  return logs.filter((l) => !l.skipped);
}

export function daysExercised(logs: ProgressLog[]): number {
  return new Set(performedLogs(logs).map((l) => l.logged_date)).size;
}

export function maxWeight(logs: ProgressLog[]): number | null {
  return maxOf(performedLogs(logs).flatMap((l) => l.sets.map((s) => num(s.weight))));
}

/** One log's value in a result type, `null` when it holds none. */
function logValue(log: ProgressLog, slug: string | null): number | null {
  if (slug === 'weight') return maxOf(log.sets.map((s) => num(s.weight)));
  if (slug === 'repetitions') return maxOf(log.sets.map((s) => num(s.reps)));
  if (slug === 'duration') return num(log.duration_seconds);
  return null;
}

/** The best (highest) value in the given result type, or `null` — `—` on screen. */
export function bestResult(logs: ProgressLog[], resultType: AllowedResultType | null): BestResult | null {
  if (!resultType || !isMeasuredSlug(resultType.slug)) return null;
  const value = maxOf(performedLogs(logs).map((l) => logValue(l, resultType.slug)));
  return value === null ? null : { slug: resultType.slug, value };
}

/** One entry per performed date, oldest first. */
export function progressDays(logs: ProgressLog[], resultType: AllowedResultType | null): ExerciseProgressDay[] {
  const byDate = new Map<string, ProgressLog[]>();
  for (const l of performedLogs(logs)) {
    const list = byDate.get(l.logged_date) ?? [];
    list.push(l);
    byDate.set(l.logged_date, list);
  }
  return [...byDate.keys()].sort().map((date) => {
    const dayLogs = byDate.get(date)!;
    // A registration is its own log, so every one was stored as Set 1: the
    // number is the set's position among that exercise's sets of the day. A row
    // of several sets (#4720) stays one entry and occupies that many positions.
    let next = 1;
    const sets = dayLogs.flatMap((l) => l.sets).map((s) => {
      const set_count = s.set_count ?? 1;
      const set_number = next;
      next += set_count;
      return { set_number, set_count, weight: num(s.weight), reps: num(s.reps) };
    });
    return {
      logged_date: date,
      max_weight: maxOf(sets.map((s) => s.weight)),
      value: maxOf(dayLogs.map((l) => logValue(l, resultType?.slug ?? null))),
      duration_seconds: maxOf(dayLogs.map((l) => num(l.duration_seconds))),
      sets,
    };
  });
}

/**
 * #4898 — one entry per record of a day, with every metric it holds. The log's duration belongs
 * to its first set row, so a duration is never repeated; a log with a duration and no set row is
 * one entry of its own.
 */
export type SessionEntry = ProgressSet & { duration_seconds?: number } & Record<string, number | null | undefined>;

export function sessionEntries(dayLogs: ProgressLog[]): SessionEntry[] {
  let next = 1;
  return dayLogs.flatMap((l) => {
    const duration = num(l.duration_seconds);
    const rows: ProgressSet[] = l.sets.length > 0 || duration === null
      ? [...l.sets].sort((a, b) => a.set_number - b.set_number)
      : [{ set_number: 1, set_count: 1, weight: null, reps: null }];
    return rows.map((s, i) => {
      const set_count = s.set_count ?? 1;
      const set_number = next;
      next += set_count;
      return { ...s, set_number, set_count, ...(i === 0 && duration !== null ? { duration_seconds: duration } : {}) };
    });
  });
}

export interface ExerciseProgressSummary {
  days_exercised: number;
  max_weight: number | null;
  result_kind: AllowedResultType | null;
  best_result: BestResult | null;
}

export function summarizeExercise(logs: ProgressLog[], allowed: AllowedResultType[]): ExerciseProgressSummary {
  const resultType = defaultResultType(allowed);
  return {
    days_exercised: daysExercised(logs),
    max_weight: maxWeight(logs),
    result_kind: resultType,
    best_result: bestResult(logs, resultType),
  };
}

/**
 * #2179 — the metrics a staff Progress card shows, one best result and one chart
 * line each. Which exist is the exercise's category (through its allowed result
 * types, derived from it, #1360): weight and repetitions are read independently
 * from the sets and never combined or chosen between.
 */
export type ProgressMetric = 'weight' | 'repetitions';
const PROGRESS_METRICS: readonly ProgressMetric[] = ['weight', 'repetitions'];

export function supportedMetrics(allowed: AllowedResultType[]): ProgressMetric[] {
  return PROGRESS_METRICS.filter((m) => allowed.some((a) => a.slug === m));
}

/**
 * #2628 — the values a staff reading form offers for an exercise: the measured
 * result types it is configured to record (per-set weight and repetitions, the
 * log's duration), in that order. An exercise configured with none of them falls
 * back to all three, so nothing it already holds becomes uneditable.
 */
export type ReadingField = 'weight' | 'repetitions' | 'duration';
const READING_FIELDS: readonly ReadingField[] = ['weight', 'repetitions', 'duration'];

export function readingFields(allowed: AllowedResultType[]): ReadingField[] {
  const fields = READING_FIELDS.filter((f) => allowed.some((a) => a.slug === f));
  return fields.length > 0 ? fields : [...READING_FIELDS];
}

export interface MetricBest { slug: ProgressMetric; value: number | null }

export function metricBests(logs: ProgressLog[], allowed: AllowedResultType[]): MetricBest[] {
  return supportedMetrics(allowed).map((slug) => ({
    slug,
    value: maxOf(performedLogs(logs).map((l) => logValue(l, slug))),
  }));
}

export interface MetricDays { slug: ProgressMetric; days: Array<{ logged_date: string; value: number | null }> }

/** One series per supported metric over every performed date, `null` where the day holds no value. */
export function metricDays(logs: ProgressLog[], allowed: AllowedResultType[]): MetricDays[] {
  return supportedMetrics(allowed).map((slug) => ({
    slug,
    days: progressDays(logs, { id: 0, slug }).map((d) => ({ logged_date: d.logged_date, value: d.value })),
  }));
}
