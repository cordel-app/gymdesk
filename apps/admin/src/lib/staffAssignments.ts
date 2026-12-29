// #4840 — the assignments of staff to Members, as the API answers them, and what a list shows of them.
import { foldText } from './entityTransfer';

/** One person related to another. `from_sessions` starts and ends by itself; `assigned` is a stored assignment. */
export interface Relation {
  id: number;
  name: string;
  is_permanent: boolean;
  assigned: boolean;
  from_sessions: boolean;
}

/** One row of either view: a Member with their staff, or a staff member with their Members. */
export interface AssignmentRow {
  id: number;
  name: string;
  related: Relation[];
}

/** The mark beside a name: Permanent, or that only their sessions hold the relation. */
export function relationMark(r: Relation): 'permanent' | 'from_sessions' | null {
  if (r.is_permanent) return 'permanent';
  return r.assigned ? null : 'from_sessions';
}

/** The rows a search keeps: by the row's own name, or by anyone related to it. */
export function filterAssignmentRows(rows: AssignmentRow[], query: string): AssignmentRow[] {
  const needle = foldText(query.trim());
  if (!needle) return rows;
  return rows.filter((row) => [row, ...row.related].some((p) => foldText(p.name).includes(needle)));
}

/** Who is offered: everybody assignable who has no stored assignment yet. */
export function assignableOptions<T extends { id: number }>(options: T[], relations: Relation[]): T[] {
  return options.filter((o) => !relations.some((r) => r.assigned && r.id === o.id));
}
