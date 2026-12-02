'use client';

import {
  disabledControls, toggleAllCenters, toggleAllMembers, toggleCenter, toggleOnline,
  toggleSpecificCenters, type MassScopeSelection,
} from '@/lib/massCommunication';

/**
 * #3739: the location picker of Send Mass Communication (#3562/#3619), shared so
 * a Staff member's Assigned Centers use the same interaction and look. All
 * centers and Specific centers uncheck each other, the individual centers are
 * enabled only under Specific centers, Online combines with either. The optional
 * All members row is the mass communication's alone. Decides nothing beyond the
 * toggles of `lib/massCommunication.ts` and resolves no label.
 */
export function CenterScopePicker({
  selection, onChange, centers, labels, testIdPrefix, showAllMembers = false, disabled = false,
}: {
  selection: MassScopeSelection;
  onChange: (update: (s: MassScopeSelection) => MassScopeSelection) => void;
  centers: { id: number; name: string }[];
  labels: { allMembers?: string; allCenters: string; specificCenters: string; online: string };
  testIdPrefix: string;
  showAllMembers?: boolean;
  disabled?: boolean;
}) {
  const off = disabledControls(selection);
  const checkbox = (checked: boolean, change: () => void, label: string, testId: string, isDisabled: boolean) => (
    <label
      key={testId}
      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: isDisabled ? 'not-allowed' : 'pointer', opacity: isDisabled ? 0.5 : 1 }}
    >
      <input type="checkbox" checked={checked} disabled={isDisabled} onChange={change} data-testid={testId} />
      {label}
    </label>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {showAllMembers && checkbox(selection.all_members, () => onChange(toggleAllMembers), labels.allMembers ?? '', `${testIdPrefix}-all-members`, disabled)}
      {checkbox(selection.all_centers, () => onChange(toggleAllCenters), labels.allCenters, `${testIdPrefix}-all-centers`, disabled || off.others)}
      {checkbox(selection.specific_centers, () => onChange(toggleSpecificCenters), labels.specificCenters, `${testIdPrefix}-specific-centers`, disabled || off.others)}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8, paddingLeft: 24 }}>
        {centers.map((c) => checkbox(
          selection.center_ids.includes(c.id), () => onChange((s) => toggleCenter(s, c.id)), c.name,
          `${testIdPrefix}-center-${c.id}`, disabled || off.centers,
        ))}
      </div>
      {checkbox(selection.online, () => onChange(toggleOnline), labels.online, `${testIdPrefix}-online`, disabled || off.others)}
    </div>
  );
}
