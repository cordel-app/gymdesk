/**
 * #3737 — a Space's maximum capacity is a positive whole number or Unlimited
 * (`capacity: null` on the wire, NULL in `spaces.capacity`). The API judges it
 * (`domain/spaceCapacity.ts`); this module only turns the form's two controls
 * into the payload value and a stored value into what the page shows.
 */

/** The value to send, or `'invalid'` when the number field holds no positive whole number. */
export function spaceCapacityPayload(unlimited: boolean, text: string): number | null | 'invalid' {
  if (unlimited) return null;
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return 'invalid';
  const n = Number(trimmed);
  return n > 0 ? n : 'invalid';
}

/** The form's two controls seeded from a stored capacity. */
export function spaceCapacityFormValues(capacity: number | null | undefined): { capacity: string; unlimited: boolean } {
  return capacity == null ? { capacity: '', unlimited: true } : { capacity: String(capacity), unlimited: false };
}

/** What a stored capacity reads as; `unlimitedLabel` is the page's resolved locale string. */
export function spaceCapacityLabel(capacity: number | null | undefined, unlimitedLabel: string): string {
  return capacity == null ? unlimitedLabel : String(capacity);
}
