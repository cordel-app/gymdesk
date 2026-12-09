/**
 * #3739: a Staff member's Assigned Centers held in the mass communication picker's
 * selection shape (`MassScopeSelection`, with `all_members` always false), so the
 * Staff form reuses its toggles and its component. Decides nothing the API does
 * not judge again (`api/src/domain/staffLocations.ts`).
 */
import { EMPTY_MASS_SELECTION, type MassScopeSelection } from './massCommunication';

export interface StaffLocationPayload {
  all_centers: boolean;
  online_access: boolean;
  center_ids: number[];
  default_center_id: number | null;
}

/** The saved assignment as the picker shows it: All centers, else Specific centers when any is held. */
export function staffSelectionFrom(
  allCenters: unknown, online: unknown, centerIds: number[],
): MassScopeSelection {
  const all = Boolean(allCenters);
  const ids = all ? [] : [...centerIds].sort((a, b) => a - b);
  return {
    ...EMPTY_MASS_SELECTION,
    all_centers: all,
    specific_centers: !all && ids.length > 0,
    online: Boolean(online),
    center_ids: ids,
  };
}

/** The centers the Default Center may be chosen from: only the specific centers held. */
export function staffSpecificCenterIds(sel: MassScopeSelection): number[] {
  return sel.specific_centers && !sel.all_centers ? sel.center_ids : [];
}

/**
 * The Default Center after a change: kept while still held, the only center when
 * exactly one is held (the API's own rule), otherwise none.
 */
export function nextDefaultCenter(sel: MassScopeSelection, current: number | null): number | null {
  const ids = staffSpecificCenterIds(sel);
  if (ids.length === 1) return ids[0];
  return current != null && ids.includes(current) ? current : null;
}

export function toStaffLocationPayload(sel: MassScopeSelection, defaultCenterId: number | null): StaffLocationPayload {
  const ids = staffSpecificCenterIds(sel);
  return {
    all_centers: sel.all_centers,
    online_access: sel.online,
    center_ids: ids,
    default_center_id: ids.length === 0 ? null : nextDefaultCenter(sel, defaultCenterId),
  };
}

/** Several specific centers held with no default among them: the save is refused. */
export function missingDefaultCenter(sel: MassScopeSelection, defaultCenterId: number | null): boolean {
  const ids = staffSpecificCenterIds(sel);
  return ids.length > 1 && (defaultCenterId == null || !ids.includes(defaultCenterId));
}

export type StaffLocationLabel = { key: 'all_centers' | 'online' } | { key: 'center'; name: string };

/** The read-only view's list, in the picker's order. */
export function staffLocationLabels(
  allCenters: unknown, online: unknown, assignments: { name: string }[],
): StaffLocationLabel[] {
  const out: StaffLocationLabel[] = [];
  if (allCenters) out.push({ key: 'all_centers' });
  else for (const a of assignments) out.push({ key: 'center', name: a.name });
  if (online) out.push({ key: 'online' });
  return out;
}

/**
 * #4133: whether the picker moved away from the assignment the form opened with.
 * An unchanged assignment is not written back, so saving the Staff form never clears
 * or alters it — a held center that is no longer active (deleted and replaced) included.
 */
export function staffLocationChanged(
  initial: StaffLocationPayload, sel: MassScopeSelection, defaultCenterId: number | null,
): boolean {
  const next = toStaffLocationPayload(sel, defaultCenterId);
  return next.all_centers !== initial.all_centers
    || next.online_access !== initial.online_access
    || next.default_center_id !== initial.default_center_id
    || next.center_ids.length !== initial.center_ids.length
    || next.center_ids.some((id, i) => id !== initial.center_ids[i]);
}
