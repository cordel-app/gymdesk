import React from 'react';
import { INTENSITY_MAX, eventIntensityLevel } from '@/lib/eventIntensity';

/**
 * #4879 — a calendar event's intensity as five flames, the first `level` of them
 * filled. This file is kept identical in both apps (`apps/admin` and
 * `apps/member`), which share no frontend module;
 * `api/src/test/calendar-event-intensity-flames.unit.test.ts` fails if they drift.
 *
 * `currentColor` only, so it is as legible as the text around it in any theme:
 * the level is told by filled against outlined, never by a hue. `label` is the
 * translated sentence carrying the exact value, for a screen reader and the
 * tooltip; `showValue` also writes `n/5`, where a touch screen has no tooltip.
 * An unset or unusable level draws nothing: the caller decides what that reads as.
 */
const FLAME = 'M12 2.5c.5 4 6.5 6.3 6.5 12.3a6.5 6.5 0 0 1-13 0c0-2.8 1.3-4.6 2.7-6 .2 1.7.8 2.8 1.9 3.4C9.9 8.7 10.3 5.2 12 2.5z';

export function IntensityFlames({ level, label, size = 14, showValue = false }: {
  level: number | string | null | undefined;
  label: string;
  size?: number;
  showValue?: boolean;
}) {
  const filled = eventIntensityLevel(level);
  if (filled === null) return null;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-intensity={filled}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0, verticalAlign: 'middle' }}
    >
      {Array.from({ length: INTENSITY_MAX }, (_, i) => {
        const on = i < filled;
        return (
          <svg
            key={i}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill={on ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
            data-flame={on ? 'on' : 'off'}
            style={{ display: 'block', flexShrink: 0, opacity: on ? 1 : 0.5 }}
          >
            <path d={FLAME} />
          </svg>
        );
      })}
      {showValue && <span aria-hidden="true" style={{ marginLeft: 4 }}>{filled}/{INTENSITY_MAX}</span>}
    </span>
  );
}
