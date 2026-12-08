// #3565 — the Members App feature toggles: validation, the off-by-default
// reading, the three mirrors in step, and the home page asking the toggle.
// #4053 — the toggles are the gym's (`gyms.members_app_features`); the readers
// take the gym's map, never a theme's tokens.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MEMBERS_APP_FEATURE_KEYS,
  applyMembersAppFeaturesInput,
  isMembersAppFeatureEnabled,
  normalizeMembersAppFeatures,
  resolvedMembersAppFeatures,
  validateMembersAppFeatures,
} from '../domain/membersAppFeatures';
import { defaultTokens, validateTokens } from '../domain/themeTokens';
import {
  MEMBERS_APP_FEATURE_DEFAULTS as MEMBER_DEFAULTS,
  MEMBERS_APP_FEATURE_KEYS as MEMBER_KEYS,
  MY_PRODUCTS_TAB_FLAGS,
  myProductsSections,
  showsBillingEventSimulation,
  showsTodaysNutritionPlanHome,
} from '../../../apps/member/src/lib/membersAppFeatures';
import { MEMBERS_APP_FEATURE_DEFAULTS } from '../domain/membersAppFeatures';
import { membershipTabs } from '../../../apps/member/src/lib/membershipPages';

const repo = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

describe('membersAppFeatures validation (#3565)', () => {
  it('accepts an absent, null, empty or well-formed map', () => {
    expect(validateTokens(defaultTokens())).toBeNull();
    expect(validateMembersAppFeatures(undefined)).toBeNull();
    expect(validateMembersAppFeatures(null)).toBeNull();
    expect(validateMembersAppFeatures({})).toBeNull();
    expect(validateMembersAppFeatures({ showTodaysNutritionPlanHome: true })).toBeNull();
    expect(validateMembersAppFeatures({ showTodaysNutritionPlanHome: false })).toBeNull();
  });

  it('refuses an unknown key, a non-boolean value or a non-object', () => {
    expect(validateMembersAppFeatures({ nope: true })).toMatch(/not a Members App feature/);
    expect(validateMembersAppFeatures({ showTodaysNutritionPlanHome: 1 })).toMatch(/must be a boolean/);
    expect(validateMembersAppFeatures([])).toMatch(/must be an object/);
    expect(validateTokens({ membersAppFeatures: 'on' })).toMatch(/must be an object/);
  });
});

describe('Today\'s Nutrition Plan is off unless the gym stores true (#3565, #4053)', () => {
  it.each([
    [null], [undefined], [{}],
    [{ showTodaysNutritionPlanHome: false }],
    [{ showTodaysNutritionPlanHome: 'true' }],
  ])('off for %j', (features) => {
    expect(isMembersAppFeatureEnabled(features, 'showTodaysNutritionPlanHome')).toBe(false);
    expect(showsTodaysNutritionPlanHome(features as any)).toBe(false);
  });

  it('on when stored true', () => {
    const features = { showTodaysNutritionPlanHome: true };
    expect(isMembersAppFeatureEnabled(features, 'showTodaysNutritionPlanHome')).toBe(true);
    expect(showsTodaysNutritionPlanHome(features)).toBe(true);
  });
});

describe('the gym-level map (#4053)', () => {
  it('normalizes a stored map to the known non-default booleans, parsing a JSON string', () => {
    expect(normalizeMembersAppFeatures(null)).toEqual({});
    expect(normalizeMembersAppFeatures('not json')).toEqual({});
    expect(normalizeMembersAppFeatures('{"showPayments":false,"showPurchases":true}')).toEqual({ showPayments: false });
    expect(normalizeMembersAppFeatures({ showTodaysNutritionPlanHome: true, nope: true, showPayments: 'x' }))
      .toEqual({ showTodaysNutritionPlanHome: true });
  });

  it('resolves every key for the Members App', () => {
    expect(resolvedMembersAppFeatures(null)).toEqual(MEMBERS_APP_FEATURE_DEFAULTS);
    expect(resolvedMembersAppFeatures({ showPayments: false }).showPayments).toBe(false);
  });

  it('applies a PUT body: unmentioned keys kept, null or the default removes, bad input refused', () => {
    const current = { showPayments: false, showTodaysNutritionPlanHome: true };
    expect(applyMembersAppFeaturesInput(current, { members_app_features: { showBillingEventSimulation: true } }))
      .toEqual({ ok: true, value: { showPayments: false, showTodaysNutritionPlanHome: true, showBillingEventSimulation: true } });
    expect(applyMembersAppFeaturesInput(current, { members_app_features: { showPayments: null, showTodaysNutritionPlanHome: false } }))
      .toEqual({ ok: true, value: {} });
    expect(applyMembersAppFeaturesInput(current, {}).ok).toBe(false);
    expect(applyMembersAppFeaturesInput(current, { members_app_features: { nope: true } }).ok).toBe(false);
    expect(applyMembersAppFeaturesInput(current, { members_app_features: { showPayments: 'no' } }).ok).toBe(false);
  });
});

describe('the three declarations agree (#3565)', () => {
  it('lists the same toggle keys in the API, the Admin editor and the Members App', () => {
    expect([...MEMBER_KEYS]).toEqual([...MEMBERS_APP_FEATURE_KEYS]);
    const admin = read('apps/admin/src/lib/membersAppFeatures.ts');
    const adminKeys = [...admin.matchAll(/\{ key: '([A-Za-z]+)'/g)].map((m) => m[1]);
    expect(adminKeys).toEqual([...MEMBERS_APP_FEATURE_KEYS]);
  });

  it('declares the same default per toggle in the three places (#3728)', () => {
    expect(MEMBER_DEFAULTS).toEqual(MEMBERS_APP_FEATURE_DEFAULTS);
    const admin = read('apps/admin/src/lib/membersAppFeatures.ts');
    const adminDefaults = Object.fromEntries(
      [...admin.matchAll(/\{ key: '([A-Za-z]+)'[^}]*defaultOn: (true|false)/g)].map((m) => [m[1], m[2] === 'true']),
    );
    expect(adminDefaults).toEqual(MEMBERS_APP_FEATURE_DEFAULTS);
  });

  it('names the same global flag per My Products tab in the editor and the Members App (#3728)', () => {
    const admin = read('apps/admin/src/lib/membersAppFeatures.ts');
    for (const flag of Object.values(MY_PRODUCTS_TAB_FLAGS)) expect(admin).toContain(`flagKey: '${flag}'`);
  });

  it('seeds the three global flags under member_web.my_membership (#3728)', () => {
    const migration = read('api/src/infra/migrations/512_my_products_section_feature_flags.js');
    for (const flag of Object.values(MY_PRODUCTS_TAB_FLAGS)) {
      expect(flag.startsWith('member_web.my_membership.')).toBe(true);
      expect(migration).toContain(`'${flag}'`);
    }
  });

  it('labels the Members App section and each toggle in the gym_settings namespace, in every locale (#4053)', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const json = JSON.parse(read(`apps/admin/locales/base/${loc}.json`));
      const ns = 'gym_settings';
      expect(json[ns].members_app_section, `${loc}.${ns}`).toBeTruthy();
      for (const key of [
        'members_feature_show_todays_nutrition_plan_home', 'members_feature_show_purchases',
        'members_feature_show_payments', 'members_feature_show_professional_services',
        'members_feature_show_billing_event_simulation',
        'members_feature_yes', 'members_feature_no', 'members_feature_disabled_by_system',
      ]) expect(json[ns][key], `${loc}.${ns}.${key}`).toBeTruthy();
      // The Theme editor no longer lists them.
      for (const themeNs of ['themes', 'gym_themes']) {
        expect(json[themeNs].group_members_features, `${loc}.${themeNs}`).toBeUndefined();
      }
    }
  });
});

describe('the Members App home asks the toggle (#3565)', () => {
  it('renders Today\'s Nutrition Plan only behind showsTodaysNutritionPlanHome()', () => {
    const page = read('apps/member/src/app/[locale]/page.tsx');
    expect(page).toMatch(/showsTodaysNutritionPlanHome\(membersAppFeatures\) && todayMeals\.length > 0/);
  });

  it('is no longer edited from the Theme editor, but from Gym Settings (#4053)', () => {
    const editor = read('apps/admin/src/components/ThemeMembersAppEditor.tsx');
    expect(editor).not.toMatch(/membersAppFeatures|MEMBERS_APP_FEATURES/);
    const settings = read('apps/admin/src/app/[locale]/gym-settings/page.tsx');
    expect(settings).toContain('<MembersAppFeaturesSection');
  });
});

describe('the My Products tab toggles default on (#3728)', () => {
  const tabs = ['showPurchases', 'showPayments', 'showProfessionalServices'] as const;

  it.each([[null], [undefined], [{}]])('on for %j', (features) => {
    for (const key of tabs) expect(isMembersAppFeatureEnabled(features, key)).toBe(true);
  });

  it('off only when the gym stores false; an unusable value is the default', () => {
    for (const key of tabs) {
      expect(isMembersAppFeatureEnabled({ [key]: false }, key)).toBe(false);
      expect(isMembersAppFeatureEnabled({ [key]: 'false' }, key)).toBe(true);
    }
  });

  it('accepts the three keys', () => {
    expect(validateMembersAppFeatures({ showPurchases: false, showPayments: true, showProfessionalServices: false })).toBeNull();
  });
});

describe('a My Products section needs both the gym setting and the global flag (#3728)', () => {
  const allFlagsOn = () => true;

  it('shows every tab with nothing configured', () => {
    expect(myProductsSections(null, allFlagsOn)).toEqual({ services: true, payments: true, purchases: true });
    expect(membershipTabs(true, myProductsSections(null, allFlagsOn))).toEqual(['products', 'services', 'payments', 'purchases']);
  });

  it('drops a tab the gym turns off', () => {
    const sections = myProductsSections({ showPayments: false }, allFlagsOn);
    expect(membershipTabs(true, sections)).toEqual(['products', 'services', 'purchases']);
  });

  it('drops a tab Cordel turns off, whatever the theme says', () => {
    const off = (key: string) => key !== MY_PRODUCTS_TAB_FLAGS.services;
    const sections = myProductsSections({ membersAppFeatures: { showProfessionalServices: true } }, off);
    expect(membershipTabs(true, sections)).toEqual(['products', 'payments', 'purchases']);
  });

  it('keeps the family-owner rule for Payments and Purchases', () => {
    expect(membershipTabs(false, myProductsSections(null, allFlagsOn))).toEqual(['products', 'services']);
  });
});

describe('the plan overview\'s Billing Event Simulation is off unless the gym stores true (#3982)', () => {
  it.each([
    [null], [undefined], [{}],
    [{ showBillingEventSimulation: false }],
    [{ showBillingEventSimulation: 'true' }],
  ])('off for %j', (features) => {
    expect(isMembersAppFeatureEnabled(features, 'showBillingEventSimulation')).toBe(false);
    expect(showsBillingEventSimulation(features as any)).toBe(false);
  });

  it('on when stored true; a legacy theme map is still accepted by the theme validation', () => {
    expect(showsBillingEventSimulation({ showBillingEventSimulation: true })).toBe(true);
    expect(validateTokens({ membersAppFeatures: { showBillingEventSimulation: true } })).toBeNull();
  });

  it('empties the overview\'s simulation through the toggle and nothing else', () => {
    const page = read('apps/member/src/app/[locale]/membership/page.tsx');
    expect(page).toMatch(/simulation: !showsBillingEventSimulation\(membersAppFeatures\) \? \[\] : o\.simulation\.dates\.map/);
  });
});
