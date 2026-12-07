import { describe, expect, it } from 'vitest';
import { orderStaffProfiles, staffProfilesOf, toggleStaffProfile, toStaffEditFormValues } from '@/app/[locale]/staff/staffProfile';
import { canWriteModule, canAccessFeature, gymRoles } from '@/config/permissions';

// #4060 — a Staff member holds one or more profiles; their access is the union.

describe('a Staff member\'s profile selection', () => {
  it('toggles a profile on and off, keeping the canonical order', () => {
    let sel = toggleStaffProfile(['Nutritionist'], 'Personal Trainer', true);
    expect(sel).toEqual(['Personal Trainer', 'Nutritionist']);
    sel = toggleStaffProfile(sel, 'Gym Manager', true);
    expect(sel).toEqual(['Gym Manager', 'Personal Trainer', 'Nutritionist']);
    expect(toggleStaffProfile(sel, 'Personal Trainer', false)).toEqual(['Gym Manager', 'Nutritionist']);
    expect(orderStaffProfiles(['Nutritionist', 'Nutritionist'])).toEqual(['Nutritionist']);
  });

  it('reads a row\'s profiles, falling back to its one stored profile', () => {
    expect(staffProfilesOf({ profile: 'Front Desk' })).toEqual(['Front Desk']);
    expect(staffProfilesOf({ profile: 'Personal Trainer', profiles: ['Nutritionist', 'Personal Trainer'] }))
      .toEqual(['Personal Trainer', 'Nutritionist']);
  });

  it('seeds the edit form with every assigned profile checked', () => {
    const row = { profile: 'Personal Trainer', profiles: ['Personal Trainer', 'Nutritionist'], hire_date: '2026-01-01' } as any;
    expect(toStaffEditFormValues(row).profiles).toEqual(['Personal Trainer', 'Nutritionist']);
  });
});

describe('the Admin checks every role a person holds', () => {
  it('reads a gym option\'s roles, else its one role', () => {
    expect(gymRoles({ role: 'front_desk' })).toEqual(['front_desk']);
    expect(gymRoles({ role: 'trainer_performance', roles: ['trainer_performance', 'nutritionist'] }))
      .toEqual(['trainer_performance', 'nutritionist']);
  });

  it('grants the union: Trainer + Nutritionist writes both Training and Nutrition', () => {
    expect(canWriteModule('trainer_performance', 'NUTRITION')).toBe(false);
    expect(canWriteModule(['trainer_performance', 'nutritionist'], 'NUTRITION')).toBe(true);
    expect(canWriteModule(['trainer_performance', 'nutritionist'], 'TRAINING')).toBe(true);
    expect(canAccessFeature(['front_desk', 'accountant'], 'SYSTEM')).toBe(false);
  });
});
