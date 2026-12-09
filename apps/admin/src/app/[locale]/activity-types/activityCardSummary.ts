/**
 * #4153: what the Activity card (Cards view only) says between its image and
 * its title — the class Duration and a compact summary of the schedule rules —
 * and the status the Activities list opens filtered to. Pure: no React, no
 * `t()`. The page resolves the weekday, ordinal and overflow labels.
 */

/** The Activities list opens showing Active activities; the filter stays changeable. */
export const DEFAULT_ACTIVITY_STATUS_FILTER = 'active';

/** `''` is "all statuses", exactly as `StatusFilter` reports it. */
export function matchesActivityStatusFilter(status: string, filter: string): boolean {
  return !filter || status === filter;
}

/** How many schedule rules a card spells out before it says `+N more`. */
export const CARD_SCHEDULE_LIMIT = 2;

export interface CardScheduleRule {
  type: 'one_off' | 'weekly' | 'monthly';
  start_date: string;
  weekday: number | null;
  weekdays: number[] | null;
  ordinal: 'first' | 'second' | 'third' | 'fourth' | 'fifth' | 'last' | null;
  start_time: string;
  end_time: string;
}

export type CardScheduleEntry =
  | { kind: 'weekly'; weekdays: number[]; time: string }
  | { kind: 'monthly'; ordinal: CardScheduleRule['ordinal']; weekday: number | null; time: string }
  | { kind: 'one_off'; date: string; time: string };

export interface CardScheduleSummary {
  entries: CardScheduleEntry[];
  /** Rules configured but not spelled out on the card. */
  more: number;
}

const KIND_ORDER: Record<CardScheduleRule['type'], number> = { weekly: 0, monthly: 1, one_off: 2 };

/** Monday first, Sunday last: how a week reads on a card. */
function weekdayRank(d: number): number {
  return d === 0 ? 7 : d;
}

/**
 * Every configured rule is counted: the first `limit` are spelled out (weekly
 * before monthly before one-off, then by start time) and the rest are the
 * overflow count, so nothing configured is silently dropped. No rules → null,
 * and the card shows no Schedule item at all.
 */
export function cardScheduleSummary(
  rules: readonly CardScheduleRule[] | null | undefined,
  limit: number = CARD_SCHEDULE_LIMIT,
): CardScheduleSummary | null {
  if (!rules || rules.length === 0) return null;
  const sorted = rules.slice().sort((a, b) =>
    KIND_ORDER[a.type] - KIND_ORDER[b.type]
    || a.start_time.localeCompare(b.start_time)
    || a.start_date.localeCompare(b.start_date));
  const entries = sorted.slice(0, limit).map((r): CardScheduleEntry => {
    const time = `${r.start_time}–${r.end_time}`;
    if (r.type === 'weekly') {
      return { kind: 'weekly', weekdays: (r.weekdays ?? []).slice().sort((a, b) => weekdayRank(a) - weekdayRank(b)), time };
    }
    if (r.type === 'monthly') return { kind: 'monthly', ordinal: r.ordinal, weekday: r.weekday, time };
    return { kind: 'one_off', date: r.start_date, time };
  });
  return { entries, more: sorted.length - entries.length };
}
