/**
 * #3563: what the communication icon picker is, without JSX — the 25 cells of its
 * fixed 5 × 5 grid (the "no icon" choice first, then the 24 icons in their declared
 * order), the locale key that names each cell and how the arrow keys move between
 * them. The component (`components/CommunicationIconPicker.tsx`) only draws this.
 */
import { COMMUNICATION_ICON_IDS, type CommunicationIconId } from '@/components/communicationIcons';

export const ICON_GRID_COLUMNS = 5;
export const ICON_GRID_ROWS = 5;

/** The grid's cells in order; `null` is the "no icon" choice. */
export const ICON_GRID_CELLS: ReadonlyArray<CommunicationIconId | null> = [null, ...COMMUNICATION_ICON_IDS];

/** The `communication_icons` key naming a cell. */
export function iconLabelKey(id: CommunicationIconId | null): string {
  return id ?? 'none';
}

/** The cell index of a value (0 for none or an unknown value). */
export function iconGridIndex(id: string | null | undefined): number {
  const i = ICON_GRID_CELLS.indexOf((id ?? null) as CommunicationIconId | null);
  return i < 0 ? 0 : i;
}

/**
 * Where a key moves the focus from `index`: the arrows step one cell (wrapping
 * along the row order) or one row (staying in the grid), Home/End jump to the
 * first/last cell. Any other key answers `null`.
 */
export function moveIconGridIndex(index: number, key: string): number | null {
  const last = ICON_GRID_CELLS.length - 1;
  switch (key) {
    case 'ArrowRight': return index >= last ? 0 : index + 1;
    case 'ArrowLeft': return index <= 0 ? last : index - 1;
    case 'ArrowDown': return index + ICON_GRID_COLUMNS > last ? index : index + ICON_GRID_COLUMNS;
    case 'ArrowUp': return index - ICON_GRID_COLUMNS < 0 ? index : index - ICON_GRID_COLUMNS;
    case 'Home': return 0;
    case 'End': return last;
    default: return null;
  }
}
