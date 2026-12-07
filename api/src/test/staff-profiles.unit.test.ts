import { describe, expect, it } from 'vitest';
import { membershipRoles, parseStaffProfilesInput, primaryProfile, rolesForProfiles } from '../domain/staffProfiles';
import { PERMISSION_MATRIX, FEATURE_PERMISSION_OVERRIDES, canWrite, canAccess, getFeaturePermission } from '../infra/permissions';

describe('parseStaffProfilesInput (#4060)', () => {
  it('orders, dedups and accepts the legacy single profile', () => {
    expect(parseStaffProfilesInput({ profiles: ['Nutritionist', 'Gym Manager', 'Nutritionist'] }))
      .toEqual({ profiles: ['Gym Manager', 'Nutritionist'] });
    expect(parseStaffProfilesInput({ profile: 'Front Desk' })).toEqual({ profiles: ['Front Desk'] });
    expect(parseStaffProfilesInput({})).toEqual({ profiles: undefined });
  });

  it('refuses rather than coerces', () => {
    for (const body of [{ profiles: [] }, { profiles: 'Front Desk' }, { profiles: ['x'] }, { profile: 'Personal Trainer & Nutritionist' }, { profiles: [1] }]) {
      expect('error' in parseStaffProfilesInput(body as any), JSON.stringify(body)).toBe(true);
    }
  });

  it('decides the primary profile and the roles', () => {
    expect(primaryProfile(['Nutritionist', 'Personal Trainer'])).toBe('Personal Trainer');
    expect(rolesForProfiles(['Nutritionist', 'Personal Trainer'])).toEqual(['trainer_performance', 'nutritionist']);
    expect(membershipRoles('trainer_performance', 'Personal Trainer,Nutritionist')).toEqual(['trainer_performance', 'nutritionist']);
    expect(membershipRoles('front_desk', null)).toEqual(['front_desk']);
  });
});

describe('the retired combined profile is exactly Trainer + Nutritionist (#4060)', () => {
  // The combined role's cells before migration 549, for the record.
  const COMBINED = {
    MEMBERS: 'R_ASSIGNED', CALENDAR: 'RW', ORGANIZATION: 'R', TRAINING: 'RW', NUTRITION: 'RW_ASSIGNED',
    FINANCIALS: 'NONE', PAYMENTS: 'NONE', SYSTEM: 'NONE', CORDEL: 'NONE',
  } as const;
  const both = ['trainer_performance', 'nutritionist'] as const;

  it('grants the same reads and writes in every module', () => {
    for (const [module, level] of Object.entries(COMBINED)) {
      const m = module as keyof typeof PERMISSION_MATRIX;
      expect(canAccess(both, m), module).toBe(level !== 'NONE' && level !== 'R_OWN');
      expect(canWrite(both, m), module).toBe(level === 'RW' || level === 'RW_ASSIGNED');
    }
  });

  it('keeps every feature override the combined role had', () => {
    expect(getFeaturePermission('trainer_performance', 'MEMBERS', 'membership.staff_communications')).toBe('RW');
    for (const row of Object.values(FEATURE_PERMISSION_OVERRIDES)) expect(row).not.toHaveProperty('trainer_perf_nutrition');
    for (const row of Object.values(PERMISSION_MATRIX)) expect(row).not.toHaveProperty('trainer_perf_nutrition');
  });
});
