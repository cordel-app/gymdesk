// #3926 — the Calendar's and My Bookings' location filter. What is offered and
// where it starts is the API's (`GET /me/locations`, `domain/memberLocationScope.ts`):
// this module only turns that answer into select options and locale keys. It
// resolves no `t()` and decides no entitlement, and the reads bound every
// answer server-side, so a value outside the list matches nothing.

export const ALL_LOCATIONS = 'all';

export interface MemberLocationOption {
  value: string;
  kind: 'online' | 'center';
  center_id: number | null;
  name: string | null;
  is_default: boolean;
}

export interface MemberLocations {
  options: MemberLocationOption[];
  show_all: boolean;
  default_value: string | null;
}

/** A label as a key in the `member_locations` namespace plus its values. */
export interface LocationLabel { key: 'all' | 'online' | 'online_default' | 'center' | 'center_default'; values: { name?: string } }

export function locationLabel(option: MemberLocationOption): LocationLabel {
  if (option.kind === 'online') return { key: option.is_default ? 'online_default' : 'online', values: {} };
  return { key: option.is_default ? 'center_default' : 'center', values: { name: option.name ?? '' } };
}

/** The select's options in order: every location first (only when several are offered), then each one. */
export function locationSelectOptions(locations: MemberLocations | null): { value: string; label: LocationLabel }[] {
  if (!locations) return [];
  const out: { value: string; label: LocationLabel }[] = [];
  if (locations.show_all) out.push({ value: ALL_LOCATIONS, label: { key: 'all', values: {} } });
  for (const o of locations.options) out.push({ value: o.value, label: locationLabel(o) });
  return out;
}

/** The label of the chosen value, for the "Showing" line; null when nothing is chosen yet. */
export function chosenLocationLabel(locations: MemberLocations | null, value: string): LocationLabel | null {
  if (!locations || !value) return null;
  return locationSelectOptions(locations).find((o) => o.value === value)?.label ?? null;
}

/** The value a read sends as `center_id`: the choice, else every entitled location. */
export function locationQueryValue(value: string): string {
  return value || ALL_LOCATIONS;
}
