'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { parseTrainingDateParam } from '@/lib/trainingWeek';

/**
 * #4431: reports the day a My Training link asks for (`?date=YYYY-MM-DD`) to the
 * page, and again whenever the query changes — which is what a link tapped while
 * the app is already open on My Training does (`NativeShell` pushes the new URL
 * onto the mounted page). Rendered inside a `<Suspense>` boundary by the page,
 * because `useSearchParams()` needs one; it draws nothing.
 */
export function TrainingDateFromLink({ onDate }: { onDate: (date: string) => void }) {
  const date = parseTrainingDateParam(useSearchParams().get('date'));
  useEffect(() => {
    if (date) onDate(date);
    // `onDate` is the page's setter; only a new date in the query re-selects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);
  return null;
}
