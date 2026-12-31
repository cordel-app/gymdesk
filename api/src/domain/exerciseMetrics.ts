/**
 * #4898 — the Recorded Metrics an exercise can be configured with (`result_types`, #154/#2225)
 * and where a log keeps each one. The one table every reader and writer of a metric goes
 * through: what a member may record, the columns a log's sets are read with, and what removing
 * a metric deletes.
 *
 * A metric's value sits on the set row, except duration, which is the log's own. The unit is in
 * the column's name; pace is seconds per kilometre.
 */
export interface ExerciseMetric {
  slug: string;
  /** The request field and the column, which share a name. */
  field: string;
  on: 'set' | 'log';
  min: number;
  max: number;
  integer: boolean;
}

/** In the order the Members App shows them. */
export const EXERCISE_METRICS: readonly ExerciseMetric[] = [
  { slug: 'weight', field: 'weight', on: 'set', min: 0, max: 9999.99, integer: false },
  { slug: 'repetitions', field: 'reps', on: 'set', min: 0, max: 9999, integer: true },
  { slug: 'distance', field: 'distance_meters', on: 'set', min: 0, max: 999999.99, integer: false },
  { slug: 'duration', field: 'duration_seconds', on: 'log', min: 0, max: 86400, integer: true },
  { slug: 'pace', field: 'pace_seconds', on: 'set', min: 0, max: 5999, integer: true },
  { slug: 'speed', field: 'speed_kmh', on: 'set', min: 0, max: 999.99, integer: false },
  { slug: 'calories', field: 'calories', on: 'set', min: 0, max: 9999, integer: true },
  { slug: 'rpe', field: 'rpe', on: 'set', min: 1, max: 10, integer: false },
  { slug: 'rest_time', field: 'rest_seconds', on: 'set', min: 0, max: 5999, integer: true },
];

export const SET_METRICS = EXERCISE_METRICS.filter((m) => m.on === 'set');

/** An exercise with no metric configured records what it always did. */
const UNCONFIGURED: readonly string[] = ['weight', 'repetitions'];

/** The metrics a member records for an exercise, in display order. */
export function recordedMetrics(configured: readonly string[]): string[] {
  const slugs = EXERCISE_METRICS.map((m) => m.slug);
  const known = slugs.filter((s) => configured.includes(s));
  return known.length > 0 ? known : slugs.filter((s) => UNCONFIGURED.includes(s));
}

const given = (v: unknown): boolean => v !== undefined && v !== null;

/**
 * The 400 message for a log's metric values, or `null` when all are acceptable: each belongs to
 * a metric the exercise records and is within its range. An exercise with nothing configured
 * restricts nothing.
 */
export function metricValueError(
  body: { duration_seconds?: unknown; sets?: unknown },
  configured: readonly string[],
): string | null {
  const restricted = EXERCISE_METRICS.some((m) => configured.includes(m.slug));
  const sets: any[] = Array.isArray(body.sets) ? body.sets : [];
  for (const m of EXERCISE_METRICS) {
    const values = (m.on === 'log' ? [body] : sets).map((row: any) => row?.[m.field]).filter(given);
    if (values.length === 0) continue;
    if (restricted && !configured.includes(m.slug)) return `This exercise does not record ${m.slug}.`;
    for (const v of values) {
      // A number, or a decimal string as an older caller may send: what MySQL would store as is.
      const n = typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) ? Number(v) : NaN;
      if (!Number.isFinite(n) || n < m.min || n > m.max || (m.integer && !Number.isInteger(n))) {
        return `${m.field} must be a ${m.integer ? 'whole ' : ''}number between ${m.min} and ${m.max}`;
      }
    }
  }
  return null;
}
