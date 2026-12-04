// #3926: the pure rule behind the Members App's location filter — which
// locations a Member's current plans entitle them to, the SQL a read appends
// for a choice, and where the filter starts.
import { describe, expect, it } from 'vitest';
import {
  buildLocationOptions, locationFilterSql, locationScopeFromAccess, type LocationScope,
} from '../domain/memberLocationScope';
import { resolveCenterAccess } from '../domain/planCenterAccess';

const centers = [{ id: 2, name: 'Parc' }, { id: 1, name: 'Centro' }, { id: 3, name: 'Other' }];
const physical: LocationScope = { all: false, centerIds: [1, 2], online: false };
const onlineOnly: LocationScope = { all: false, centerIds: [], online: true };
const mixed: LocationScope = { all: false, centerIds: [1], online: true };

describe('locationScopeFromAccess', () => {
  it('no current plan is no restriction', () => {
    expect(locationScopeFromAccess(false, resolveCenterAccess([], null))).toBeNull();
  });
  it('carries what the plans grant', () => {
    expect(locationScopeFromAccess(true, resolveCenterAccess([{ mode: 'online', centerIds: [] }], null)))
      .toEqual({ all: false, centerIds: [], online: true });
    expect(locationScopeFromAccess(true, resolveCenterAccess([{ mode: 'specific_centers', centerIds: [3, 1] }], null)))
      .toEqual({ all: false, centerIds: [1, 3], online: false });
  });
});

describe('locationFilterSql', () => {
  it('every location: physical centers only, never Online, for a physical-only member', () => {
    const f = locationFilterSql(physical, 'all', null)!;
    expect(f.sql).not.toMatch(/= 'online'\)?$/);
    expect(f.sql).toContain("NOT COALESCE(ce.location_type, 'physical') = 'online'");
    expect(f.params).toEqual([1, 2]);
  });
  it('every location for an Online-only member is Online events only', () => {
    expect(locationFilterSql(onlineOnly, 'all', null)).toEqual({ sql: "COALESCE(ce.location_type, 'physical') = 'online'", params: [] });
  });
  it('mixed access spans both', () => {
    const f = locationFilterSql(mixed, 'all', null)!;
    expect(f.sql.startsWith('(')).toBe(true);
    expect(f.params).toEqual([1]);
  });
  it('a choice outside the scope matches nothing', () => {
    expect(locationFilterSql(physical, 'online', null)!.sql).toBe('1 = 0');
    expect(locationFilterSql(physical, '3', null)!.sql).toBe('1 = 0');
    expect(locationFilterSql(onlineOnly, '1', null)!.sql).toBe('1 = 0');
    expect(locationFilterSql(physical, 'abc', null)!.sql).toBe('1 = 0');
  });
  it('a center choice never shows an Online event', () => {
    expect(locationFilterSql(mixed, '1', null)).toEqual({
      sql: "(NOT COALESCE(ce.location_type, 'physical') = 'online' AND (ce.center_id IS NULL OR ce.center_id = ?))", params: [1],
    });
  });
  it('no current plan and no choice appends nothing', () => {
    expect(locationFilterSql(null, 'all', null)).toBeNull();
    expect(locationFilterSql(null, undefined, null)).toBeNull();
  });
  it('no choice falls back to the active center inside the scope', () => {
    expect(locationFilterSql(physical, undefined, 3)!.sql).toBe('1 = 0');
    expect(locationFilterSql(physical, undefined, 1)!.params).toEqual([1]);
  });
});

describe('buildLocationOptions', () => {
  const base = { activeCenters: centers, onlineOffered: true, memberIsOnline: false, memberDefaultCenterId: null };
  it('a physical-only member is offered their centers only, sorted, no Online', () => {
    const r = buildLocationOptions({ ...base, scope: physical, memberDefaultCenterId: 2 });
    expect(r.options.map((o) => o.value)).toEqual(['1', '2']);
    expect(r.show_all).toBe(true);
    expect(r.default_value).toBe('2');
    expect(r.options.find((o) => o.value === '2')!.is_default).toBe(true);
  });
  it('an Online-only member is offered Online only, selected, with no "all"', () => {
    const r = buildLocationOptions({ ...base, scope: onlineOnly, memberIsOnline: true });
    expect(r.options.map((o) => o.value)).toEqual(['online']);
    expect(r.show_all).toBe(false);
    expect(r.default_value).toBe('online');
    expect(r.options[0].is_default).toBe(true);
  });
  it('an Online Member defaults to Online when entitled to it', () => {
    expect(buildLocationOptions({ ...base, scope: mixed, memberIsOnline: true }).default_value).toBe('online');
  });
  it('a default center that is not entitled is not chosen', () => {
    const r = buildLocationOptions({ ...base, scope: physical, memberDefaultCenterId: 3 });
    expect(r.default_value).toBe('all');
    expect(r.options.some((o) => o.is_default)).toBe(false);
    const single = buildLocationOptions({ ...base, scope: { all: false, centerIds: [1], online: false }, memberDefaultCenterId: 3 });
    expect(single.default_value).toBe('1');
    expect(single.show_all).toBe(false);
  });
  it('nothing entitled offers nothing', () => {
    expect(buildLocationOptions({ ...base, scope: { all: false, centerIds: [], online: false } }))
      .toEqual({ options: [], show_all: false, default_value: null });
  });
  it('an unrestricted member is offered every center, and Online only where the gym runs it', () => {
    expect(buildLocationOptions({ ...base, scope: null }).options.map((o) => o.value)).toEqual(['1', '3', '2', 'online']);
    expect(buildLocationOptions({ ...base, scope: null, onlineOffered: false }).options.map((o) => o.value)).toEqual(['1', '3', '2']);
  });
});
