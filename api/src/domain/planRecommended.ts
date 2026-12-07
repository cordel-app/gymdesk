/**
 * #3991 — a Membership Plan's Recommended flag (`membership_plans.recommended`).
 *
 * The one place a request's value is judged, with the three answers of every
 * partial write: a field the request does not mention keeps what is stored, a
 * boolean (or the 0/1 the column stores and every read returns) sets it, and
 * anything else is a 400 rather than a coercion — the string `"false"` is
 * truthy and would silently recommend a plan (#832's reason).
 */
export type RecommendedInput =
  | { kind: 'absent' }
  | { kind: 'value'; value: 0 | 1 }
  | { kind: 'error'; error: string };

export function parsePlanRecommendedInput(body: Record<string, unknown> | null | undefined): RecommendedInput {
  if (!body || !('recommended' in body) || body.recommended === undefined) return { kind: 'absent' };
  const v = body.recommended;
  if (v === true || v === 1) return { kind: 'value', value: 1 };
  if (v === false || v === 0) return { kind: 'value', value: 0 };
  return { kind: 'error', error: 'recommended must be a boolean' };
}
