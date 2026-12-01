// #2609 stage 3 — which family member receives each unit of an Individual Product a
// Membership Plan includes, decided in one place. Pure: the SQL half is
// `api/src/api/plan-unit-assignees.ts`.
//
// Every covered member receives the configured quantity of an `individual` Product; a `shared`
// Product has no per-member assignee (#2393). The owner/payer receives no Individual benefit
// unless the plan covers them. Stored unit assignees are a legacy representation of these lines.

/** Legacy per-unit distribution, retained for the historical committed-line conversion only. */
export function defaultUnitAssignees(quantity: number, recipientIds: readonly number[], _ownerId: number): number[] {
  const n = Math.max(0, Math.trunc(quantity));
  if (recipientIds.length === 0) return [];
  const pool = recipientIds;
  return Array.from({ length: n }, (_, i) => pool[i % pool.length]);
}

/**
 * #3682 — who an Individual unit of a plan may go to: only the plan's beneficiaries.
 */
export function planUnitRecipients<T>(beneficiaries: readonly T[], _owner: T): T[] {
  return [...beneficiaries];
}

/** A stored `unit_assignees` value as a list of ids (a JSON string, an array, or nothing). */
export function readStoredUnitAssignees(raw: unknown): (number | null)[] | null {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(value)) return null;
  return value.map((v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
  });
}

/**
 * The member each unit of a line is for, or `null` for a `shared` Product (no per-unit
 * assignee). Always exactly `quantity` entries, every one an eligible member.
 */
export function effectiveUnitAssignees(input: {
  stored: unknown;
  quantity: number;
  sharingType: string | null | undefined;
  ownerId: number;
  /** The plan's beneficiaries, in their order. */
  beneficiaryIds: readonly number[];
  /** Everyone a unit may be given to: `planUnitRecipients()` (#3682). */
  eligibleIds: readonly number[];
  /**
   * #2657 stage 3 — the member the line is for once it is split per member: every unit is
   * theirs, whatever the stored override or the default distribution would say.
   */
  assignedMemberId?: number | null;
}): number[] | null {
  if (input.sharingType === 'shared') return null;
  if (input.assignedMemberId != null) {
    return Array.from({ length: Math.max(0, Math.trunc(input.quantity)) }, () => input.assignedMemberId as number);
  }
  const defaults = defaultUnitAssignees(input.quantity, input.beneficiaryIds, input.ownerId);
  const stored = readStoredUnitAssignees(input.stored) ?? [];
  const eligible = new Set(input.eligibleIds);
  return defaults.map((fallback, i) => {
    const s = stored[i];
    return s != null && eligible.has(s) ? s : fallback;
  });
}

export type UnitAssigneesRefusal =
  | 'assignees_invalid' | 'assignees_wrong_length' | 'assignee_not_in_family' | 'assignee_not_allowed'
  | 'assignees_must_cover_each_member';

export const UNIT_ASSIGNEES_MESSAGES: Record<UnitAssigneesRefusal, string> = {
  assignees_invalid: 'assignees must be an array of member ids',
  assignees_wrong_length: 'assignees must name one member per unit of the line',
  assignee_not_in_family: 'Each unit must be assigned to a member this plan covers',
  assignee_not_allowed: 'A shared product is not assigned to one family member',
  assignees_must_cover_each_member: 'An Individual Product must keep its configured quantity for every covered member',
};

/**
 * Judges a request's per-unit distribution for one line: one positive member id per unit,
 * each eligible; a shared Product takes none. Refuses rather than coerces.
 */
export function parseUnitAssigneesInput(input: {
  raw: unknown;
  quantity: number;
  sharingType: string | null | undefined;
  eligibleIds: readonly number[];
}): { ok: true; assignees: number[] } | { ok: false; error: UnitAssigneesRefusal } {
  if (input.sharingType === 'shared') return { ok: false, error: 'assignee_not_allowed' };
  if (!Array.isArray(input.raw)) return { ok: false, error: 'assignees_invalid' };
  const ids: number[] = [];
  for (const v of input.raw) {
    const n = Number(v);
    if (v === null || v === '' || typeof v === 'boolean' || !Number.isInteger(n) || n <= 0) {
      return { ok: false, error: 'assignees_invalid' };
    }
    ids.push(n);
  }
  if (ids.length !== Math.trunc(input.quantity)) return { ok: false, error: 'assignees_wrong_length' };
  const eligible = new Set(input.eligibleIds);
  if (ids.some((id) => !eligible.has(id))) return { ok: false, error: 'assignee_not_in_family' };
  return { ok: true, assignees: ids };
}
