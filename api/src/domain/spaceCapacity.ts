/**
 * #3737 — what a request may say about a Space's maximum capacity.
 *
 * `spaces.capacity` NULL means **Unlimited**: the Space imposes no ceiling on
 * the events held in it (`effectiveEventCapacity()` skips it). The three
 * answers are every partial write's: a field the request does not mention
 * keeps what is stored, an explicit `null` (or the word `'unlimited'`) is
 * Unlimited, a positive integer is that limit, and anything else is a 400,
 * never a coercion.
 */
export type SpaceCapacityInput =
  | { kind: 'absent' }
  | { kind: 'value'; capacity: number | null }
  | { kind: 'invalid' };

export function parseSpaceCapacityInput(body: Record<string, unknown>): SpaceCapacityInput {
  if (!('capacity' in body) || body.capacity === undefined) return { kind: 'absent' };
  const raw = body.capacity;
  if (raw === null || raw === 'unlimited') return { kind: 'value', capacity: null };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n <= 0) return { kind: 'invalid' };
  return { kind: 'value', capacity: n };
}

export const SPACE_CAPACITY_ERROR = 'capacity must be a positive integer or null (Unlimited)';
