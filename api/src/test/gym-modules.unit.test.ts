// #4580 — the pure half of a gym's Application Modules (`domain/gymModules.ts`).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GYM_MODULES,
  applyGymModulesInput,
  disabledFeatureKeys,
  disabledModulesColumn,
  effectiveFlagMap,
  gymModuleStates,
  isKeyCoveredBy,
  normalizeDisabledModules,
} from '../domain/gymModules';

describe('the stored value', () => {
  it('NULL, malformed and unknown entries read as "nothing disabled"', () => {
    expect(normalizeDisabledModules(null)).toEqual([]);
    expect(normalizeDisabledModules('not json')).toEqual([]);
    expect(normalizeDisabledModules({ training: false })).toEqual([]);
    expect(normalizeDisabledModules(['goals', 'payments', 'training'])).toEqual(['training', 'goals']);
    expect(normalizeDisabledModules('["calendar"]')).toEqual(['calendar']);
  });

  it('every module resolves to on/off', () => {
    expect(gymModuleStates(['products'])).toEqual({
      training: true, nutrition: true, calendar: true, bookings: true, products: false, goals: true,
    });
  });

  it('every module on is stored as NULL', () => {
    expect(disabledModulesColumn([])).toBeNull();
    expect(disabledModulesColumn(['training'])).toBe('["training"]');
  });
});

describe('the Cordel input', () => {
  it('changes only the modules it names', () => {
    expect(applyGymModulesInput(['training'], { goals: false })).toEqual({ ok: true, disabled: ['training', 'goals'] });
    expect(applyGymModulesInput(['training', 'goals'], { training: true })).toEqual({ ok: true, disabled: ['goals'] });
  });

  it('refuses anything but booleans on known modules', () => {
    expect(applyGymModulesInput(null, { payments: false }).ok).toBe(false);
    expect(applyGymModulesInput(null, { training: 0 }).ok).toBe(false);
    expect(applyGymModulesInput(null, ['training']).ok).toBe(false);
    expect(applyGymModulesInput(null, null).ok).toBe(false);
  });
});

describe('the keys a module switches off', () => {
  it('cover their descendants and nothing beside them', () => {
    expect(isKeyCoveredBy('training.exercises', ['training'])).toBe(true);
    expect(isKeyCoveredBy('training', ['training'])).toBe(true);
    expect(isKeyCoveredBy('training_extra', ['training'])).toBe(false);
    expect(isKeyCoveredBy('nutrition.personal_goals', ['nutrition.nutrition_library'])).toBe(false);
  });

  it('Products hides its catalogue in the apps but leaves the API serving it', () => {
    expect(disabledFeatureKeys(['products'], { uiOnly: true })).toContain('financials.products');
    expect(disabledFeatureKeys(['products'], { uiOnly: false })).not.toContain('financials.products');
  });

  it('Nutrition and Goals are independent: Personal Goals belong to Goals', () => {
    const nutrition = disabledFeatureKeys(['nutrition'], { uiOnly: true });
    expect(isKeyCoveredBy('nutrition.personal_goals', nutrition)).toBe(false);
    expect(isKeyCoveredBy('nutrition.nutrition_library.nutrition_goals', nutrition)).toBe(true);
    expect(isKeyCoveredBy('nutrition.personal_goals', disabledFeatureKeys(['goals'], { uiOnly: true }))).toBe(true);
  });
});

describe('the flag map a gym sees', () => {
  const platform = {
    training: true,
    'training.exercises': true,
    'membership.members.training_plan': true,
    'nutrition.nutrition_plans': false,
  };

  it('is the platform map when every module is on', () => {
    expect(effectiveFlagMap(platform, [])).toBe(platform);
  });

  it('switches every covered key off, descendants included, and never switches one on', () => {
    const map = effectiveFlagMap(platform, ['training']);
    expect(map.training).toBe(false);
    expect(map['training.exercises']).toBe(false);
    expect(map['membership.members.training_plan']).toBe(false);
    expect(map['member_web.my_products']).toBe(false);
    expect(map['nutrition.nutrition_plans']).toBe(false);
    expect(effectiveFlagMap(platform, ['goals'])['nutrition.nutrition_plans']).toBe(false);
  });
});

describe('the Admin App mirrors the module list', () => {
  it('apps/admin/src/lib/gymModules.ts declares the same modules in the same order', () => {
    const src = readFileSync(resolve(__dirname, '../../../apps/admin/src/lib/gymModules.ts'), 'utf8');
    const match = src.match(/export const GYM_MODULES = \[([^\]]*)\] as const;/);
    expect(match).not.toBeNull();
    const adminList = match![1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
    expect(adminList).toEqual([...GYM_MODULES]);
  });
});
