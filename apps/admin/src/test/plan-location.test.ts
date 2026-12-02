import { describe, expect, it } from 'vitest';
import { isOnlinePlan, planLocationPayload, planLocationSummary } from '@/app/[locale]/plans/planProfile';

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

describe('planLocationPayload / isOnlinePlan', () => {
  it('sends Online, a Center id, or nothing when none is chosen', () => {
    expect(planLocationPayload('online')).toBe('online');
    expect(planLocationPayload('12')).toBe(12);
    expect(planLocationPayload('')).toBeNull();
  });

  it('knows an Online plan', () => {
    expect(isOnlinePlan({ center_access_mode: 'online' })).toBe(true);
    expect(isOnlinePlan({ center_access_mode: 'specific_centers' })).toBe(false);
  });
});
