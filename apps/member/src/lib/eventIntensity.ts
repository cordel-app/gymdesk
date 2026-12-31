/**
 * #4879 — the intensity scale of a calendar event. Kept identical in both apps,
 * beside `components/IntensityFlames.tsx`, which draws it.
 */
export const INTENSITY_MAX = 5;

/** A stored intensity → 1–5, or `null` when the event has none. */
export function eventIntensityLevel(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= INTENSITY_MAX ? n : null;
}
