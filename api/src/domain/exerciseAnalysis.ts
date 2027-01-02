/**
 * #4914 — what My Progress lets a member analyse of one exercise: its views (weight, reps,
 * volume, duration), its total volume and its personal records. Derived on read from the same
 * logs as `exerciseProgress.ts`, one session being one logged date; nothing is stored.
 *
 * * **A view exists only when the exercise records its metrics and the logs hold data for it.**
 *   An exercise with no metric configured is judged by its data alone.
 * * **Reps are only ever compared at the same weight**: one list of points per weight.
 * * **A missing value is never 0.** A set without weight or without reps has no volume: it is
 *   left out and counted in `sets_without_volume`.
 */
import { EXERCISE_METRICS } from './exerciseMetrics';
import {
  progressDays, summarizeExercise,
  type AllowedResultType, type ExerciseProgressDay, type ExerciseProgressSummary, type ProgressLog, type ProgressSet,
} from './exerciseProgress';

export type ProgressView = 'weight' | 'reps' | 'volume' | 'duration';

export interface SessionPoint { logged_date: string; value: number }
/** `incomplete`: the session also holds sets without weight or reps, which its volume leaves out. */
export interface VolumePoint extends SessionPoint { incomplete: boolean }
/** `weight` is null for the sets recorded with reps and no weight. */
export interface RepsAtWeight { weight: number | null; points: SessionPoint[] }

export interface PersonalRecords {
  max_weight: SessionPoint | null;
  /** Most reps in one set at each weight, heaviest first. */
  reps_by_weight: Array<SessionPoint & { weight: number | null }>;
  max_session_volume: SessionPoint | null;
}

export interface ExerciseAnalysis {
  views: ProgressView[];
  weight: SessionPoint[];
  reps_by_weight: RepsAtWeight[];
  volume: VolumePoint[];
  duration: SessionPoint[];
  sets_without_volume: number;
  records: PersonalRecords;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function recorder(allowed: AllowedResultType[]): (slug: string) => boolean {
  const configured = allowed.map((a) => a.slug).filter((s) => EXERCISE_METRICS.some((m) => m.slug === s));
  return (slug) => configured.length === 0 || configured.includes(slug);
}

const setsIn = (s: ProgressSet): number => s.set_count ?? 1;
const hasVolume = (s: ProgressSet): boolean => s.weight !== null && s.reps !== null;

/** The volume of a session's complete sets, or `null` when it has none. */
function sessionVolume(day: ExerciseProgressDay): number | null {
  const complete = day.sets.filter(hasVolume);
  return complete.length === 0 ? null : round2(complete.reduce((sum, s) => sum + s.weight! * s.reps! * setsIn(s), 0));
}

const points = (days: ExerciseProgressDay[], value: (d: ExerciseProgressDay) => number | null): SessionPoint[] =>
  days.flatMap((d) => {
    const v = value(d);
    return v === null ? [] : [{ logged_date: d.logged_date, value: v }];
  });

/** The highest point and the first date it was reached; 0 is no record. */
function record(list: SessionPoint[]): SessionPoint | null {
  const best = list.reduce<SessionPoint | null>((top, p) => (top === null || p.value > top.value ? p : top), null);
  return best && best.value > 0 ? { logged_date: best.logged_date, value: best.value } : null;
}

function repsByWeight(days: ExerciseProgressDay[]): RepsAtWeight[] {
  const byWeight = new Map<number | null, Map<string, number>>();
  for (const day of days) {
    for (const s of day.sets) {
      if (s.reps === null) continue;
      const dates = byWeight.get(s.weight) ?? new Map<string, number>();
      dates.set(day.logged_date, Math.max(dates.get(day.logged_date) ?? 0, s.reps));
      byWeight.set(s.weight, dates);
    }
  }
  return [...byWeight]
    .sort(([a], [b]) => (b ?? -1) - (a ?? -1))
    .map(([weight, dates]) => ({ weight, points: [...dates].map(([logged_date, value]) => ({ logged_date, value })) }));
}

export function analyzeExercise(logs: ProgressLog[], allowed: AllowedResultType[]): ExerciseAnalysis {
  const records = recorder(allowed);
  const days = progressDays(logs, null);
  const withVolume = records('weight') && records('repetitions');

  const weight = records('weight') ? points(days, (d) => d.max_weight) : [];
  // An exercise that does not record weight compares its reps with no regard to it.
  const repDays = records('weight') ? days : days.map((d) => ({ ...d, sets: d.sets.map((s) => ({ ...s, weight: null })) }));
  const reps = records('repetitions') ? repsByWeight(repDays) : [];
  const volume: VolumePoint[] = withVolume
    ? points(days, sessionVolume).map((p) => ({
      ...p, incomplete: days.find((d) => d.logged_date === p.logged_date)!.sets.some((s) => !hasVolume(s)),
    }))
    : [];
  const duration = records('duration') ? points(days, (d) => d.duration_seconds) : [];

  // Sets whose weight was left empty may have been done at any weight: no record among them,
  // unless the exercise has no weight at all.
  const weightless = weight.length === 0;
  return {
    views: ([['weight', weight], ['reps', reps], ['volume', volume], ['duration', duration]] as const)
      .filter(([, data]) => data.length > 0).map(([view]) => view),
    weight,
    reps_by_weight: reps,
    volume,
    duration,
    sets_without_volume: withVolume
      ? days.flatMap((d) => d.sets).filter((s) => !hasVolume(s)).reduce((sum, s) => sum + setsIn(s), 0)
      : 0,
    records: {
      max_weight: record(weight),
      reps_by_weight: reps.filter((r) => r.weight !== null || weightless).flatMap((r) => {
        const best = record(r.points);
        return best ? [{ weight: r.weight, ...best }] : [];
      }),
      // A session with sets left out has no complete volume to compare.
      max_session_volume: record(volume.filter((p) => !p.incomplete)),
    },
  };
}

/** The member's own summary: a weight figure only for an exercise that records weight. */
export function summarizeForMember(
  logs: ProgressLog[], allowed: AllowedResultType[],
): ExerciseProgressSummary & { total_volume: number | null } {
  const { volume } = analyzeExercise(logs, allowed);
  const summary = summarizeExercise(logs, allowed);
  return {
    ...summary,
    max_weight: recorder(allowed)('weight') ? summary.max_weight : null,
    total_volume: volume.length === 0 ? null : round2(volume.reduce((sum, p) => sum + p.value, 0)),
  };
}
