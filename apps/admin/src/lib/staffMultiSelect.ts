// #4759 — the pure rules of the staff-member selector: what a search shows, what
// a tick changes and what the closed control reads.
import { foldText } from './entityTransfer';

export interface StaffOption {
  id: number;
  name: string;
}

/** Up to this many people are named in the closed control; more are counted. */
export const STAFF_NAMES_SHOWN = 2;

/** The people whose name contains the search, ignoring case and accents. */
export function filterStaffOptions(options: StaffOption[], query: string): StaffOption[] {
  const needle = foldText(query);
  return needle ? options.filter((o) => foldText(o.name).includes(needle)) : options;
}

export function toggleStaffId(selected: number[], id: number): number[] {
  return selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id];
}

/** What the closed control reads: a prompt, the names, or a count. */
export function staffSelectionText(
  options: StaffOption[],
  selected: number[],
  t: (key: 'placeholder' | 'count', values?: { count: number }) => string,
): string {
  if (selected.length === 0) return t('placeholder');
  if (selected.length > STAFF_NAMES_SHOWN) return t('count', { count: selected.length });
  return selectedStaffNames(options, selected);
}

export function selectedStaffNames(options: StaffOption[], selected: number[]): string {
  return selected.map((id) => options.find((o) => o.id === id)?.name ?? `#${id}`).join(', ');
}
