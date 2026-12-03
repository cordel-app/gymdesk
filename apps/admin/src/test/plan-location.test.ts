import { describe, expect, it } from 'vitest';
import {
  centersEditBlocked, emptyPlanCreationLocation, isOnlinePlan, planCreationLocationPayload, planLocationSummary,
} from '@/app/[locale]/plans/planProfile';

// #3744 stage 1: the Plans table's Center column and the create form's location.
describe('planLocationSummary', () => {
  it('names each center access mode', () => {
    expect(planLocationSummary({ center_access_mode: 'online' })).toEqual({ kind: 'online' });
    expect(planLocationSummary({ center_access_mode: 'all_centers' })).toEqual({ kind: 'all_centers' });
    expect(planLocationSummary({ center_access_mode: 'member_default_center' })).toEqual({ kind: 'member_default_center' });
    expect(planLocationSummary({ center_access_mode: 'specific_centers', centers: [{ name: 'Alpha' }] }))
      .toEqual({ kind: 'centers', names: ['Alpha'], online: false });
  });

  it('reads a legacy specific plan naming nothing as every center, as the resolver does', () => {
    expect(planLocationSummary({ center_access_mode: 'specific_centers', centers: [], online_access: 0 })).toEqual({ kind: 'all_centers' });
    expect(planLocationSummary({ center_access_mode: 'specific_centers', centers: [], online_access: 1 }))
      .toEqual({ kind: 'centers', names: [], online: true });
  });
});

// #3884: the create form chooses a location type, then a physical plan's center applicability.
describe('planCreationLocationPayload', () => {
  it('requires a location type', () => {
    expect(planCreationLocationPayload(emptyPlanCreationLocation())).toEqual({ errorKey: 'plans.error_location_required' });
  });

  it('sends Online with no center', () => {
    expect(planCreationLocationPayload({ type: 'online', mode: 'specific_centers', centerIds: [3] }))
      .toEqual({ body: { location: 'online' } });
  });

  it('sends a physical plan at All centers or the Member default center with no center ids', () => {
    expect(planCreationLocationPayload({ type: 'physical', mode: 'all_centers', centerIds: [3] }))
      .toEqual({ body: { location: 'physical', center_access_mode: 'all_centers' } });
    expect(planCreationLocationPayload({ type: 'physical', mode: 'member_default_center', centerIds: [] }))
      .toEqual({ body: { location: 'physical', center_access_mode: 'member_default_center' } });
  });

  it('sends Specific centers with their ids and blocks an empty selection', () => {
    expect(planCreationLocationPayload({ type: 'physical', mode: 'specific_centers', centerIds: [1, 2] }))
      .toEqual({ body: { location: 'physical', center_access_mode: 'specific_centers', center_ids: [1, 2] } });
    expect(planCreationLocationPayload({ type: 'physical', mode: 'specific_centers', centerIds: [] }))
      .toEqual({ errorKey: 'plans.error_specific_centers_required' });
  });
});

describe('centersEditBlocked / isOnlinePlan', () => {
  it('blocks saving Specific centers with none checked', () => {
    expect(centersEditBlocked({ center_access_mode: 'all_centers' }, 'specific_centers', [])).toBe(true);
    expect(centersEditBlocked({ center_access_mode: 'specific_centers', centers: [{}] }, 'specific_centers', [])).toBe(true);
    expect(centersEditBlocked({ center_access_mode: 'all_centers' }, 'specific_centers', [4])).toBe(false);
    expect(centersEditBlocked({ center_access_mode: 'specific_centers', centers: [{}] }, 'all_centers', [])).toBe(false);
  });

  it('keeps a legacy specific plan that already names no center', () => {
    expect(centersEditBlocked({ center_access_mode: 'specific_centers', centers: [], online_access: 0 }, 'specific_centers', [])).toBe(false);
  });

  it('knows an Online plan', () => {
    expect(isOnlinePlan({ center_access_mode: 'online' })).toBe(true);
    expect(isOnlinePlan({ center_access_mode: 'specific_centers' })).toBe(false);
  });
});
