/**
 * #4698 — the Quantity and Unit of a Nutrition Plan goal, each optional on its own: *Fasting*
 * has neither, *Protein* has both. One rule for the three routers that write a goal (gym
 * template, Assigned Nutrition Plan, Cordel Base template).
 *
 * `null` and a blank string both mean "not given" and are stored as NULL — never as `0` or
 * `''`, which would read as a target the staff did not set. An explicit `0` stays `0`.
 */
type Parsed<T> = { value: T | null } | { error: string };

export function parseGoalQuantity(input: unknown): Parsed<number> {
  if (input === undefined || input === null) return { value: null };
  if (typeof input === 'string' && input.trim() === '') return { value: null };
  const value = typeof input === 'number' || typeof input === 'string' ? Number(input) : NaN;
  return Number.isFinite(value) ? { value } : { error: 'quantity must be a number, or null for none' };
}

export function parseGoalUnit(input: unknown): Parsed<string> {
  if (input === undefined || input === null) return { value: null };
  if (typeof input !== 'string') return { error: 'unit must be a string, or null for none' };
  return { value: input.trim() || null };
}
