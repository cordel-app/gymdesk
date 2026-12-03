/**
 * #3833: an occurrence's own intensity, judged in one place.
 *
 * The scale is the Activity's (1..5, `activity_types.intensity_level`), and a
 * Calendar Event takes its Activity's value when it is created. A request's
 * value has the three answers every partial write here has: a field the
 * request does not mention keeps what the event holds (`undefined`), an
 * explicit `null`/`''` clears it, an integer 1..5 sets it, and anything else is
 * a 400 rather than a coercion.
 */
export const MIN_INTENSITY = 1;
export const MAX_INTENSITY = 5;

export type IntensityInput = { value: number | null | undefined } | { error: string };

export function parseEventIntensityInput(body: Record<string, unknown>): IntensityInput {
  if (!('intensity_level' in body)) return { value: undefined };
  const raw = body.intensity_level;
  if (raw === null || raw === '') return { value: null };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < MIN_INTENSITY || n > MAX_INTENSITY) {
    return { error: `intensity_level must be an integer between ${MIN_INTENSITY} and ${MAX_INTENSITY}, or null` };
  }
  return { value: n };
}
