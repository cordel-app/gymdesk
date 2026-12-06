// #3565 — the Members App feature toggles: validation, the off-by-default
// reading, the three mirrors in step, and the home page asking the toggle.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MEMBERS_APP_FEATURE_KEYS,
  isMembersAppFeatureEnabled,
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

describe('Today\'s Nutrition Plan is off unless the theme stores true (#3565)', () => {
  it.each([
    [null], [undefined], [{}], [defaultTokens()],
    [{ membersAppFeatures: {} }],
    [{ membersAppFeatures: { showTodaysNutritionPlanHome: false } }],
    [{ membersAppFeatures: { showTodaysNutritionPlanHome: 'true' } }],
  ])('off for %j', (tokens) => {
    expect(isMembersAppFeatureEnabled(tokens, 'showTodaysNutritionPlanHome')).toBe(false);
    expect(showsTodaysNutritionPlanHome(tokens)).toBe(false);
  });

  it('on when stored true', () => {
    const tokens = { membersAppFeatures: { showTodaysNutritionPlanHome: true } };
    expect(isMembersAppFeatureEnabled(tokens, 'showTodaysNutritionPlanHome')).toBe(true);
    expect(showsTodaysNutritionPlanHome(tokens)).toBe(true);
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

  it('labels the FEATURES subsection and each toggle in both theme namespaces, in every locale', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const json = JSON.parse(read(`apps/admin/locales/base/${loc}.json`));
      for (const ns of ['themes', 'gym_themes']) {
        expect(json[ns].group_members_features, `${loc}.${ns}`).toBeTruthy();
        for (const key of [
          'members_feature_show_todays_nutrition_plan_home', 'members_feature_show_purchases',
          'members_feature_show_payments', 'members_feature_show_professional_services',
          'members_feature_show_billing_event_simulation',
          'members_feature_yes', 'members_feature_no', 'members_feature_disabled_by_system',
        ]) expect(json[ns][key], `${loc}.${ns}.${key}`).toBeTruthy();
      }
    }
  });
});

describe('the Members App home asks the toggle (#3565)', () => {
  it('renders Today\'s Nutrition Plan only behind showsTodaysNutritionPlanHome()', () => {
    const page = read('apps/member/src/app/[locale]/page.tsx');
    expect(page).toMatch(/showsTodaysNutritionPlanHome\(theme\?\.tokens\) && todayMeals\.length > 0/);
  });

  it('places FEATURES above Images in the shared editor', () => {
    const editor = read('apps/admin/src/components/ThemeMembersAppEditor.tsx');
    expect(editor.indexOf('renderSubsection(MEMBERS_APP_FEATURES_SECTION'))
      .toBeLessThan(editor.indexOf('renderSubsection(MEMBERS_APP_IMAGES_SECTION'));
  });
});

describe('the My Products tab toggles default on (#3728)', () => {
  const tabs = ['showPurchases', 'showPayments', 'showProfessionalServices'] as const;

  it.each([[null], [undefined], [{}], [defaultTokens()], [{ membersAppFeatures: {} }]])('on for %j', (tokens) => {
    for (const key of tabs) expect(isMembersAppFeatureEnabled(tokens, key)).toBe(true);
  });

  it('off only when the theme stores false; an unusable value is the default', () => {
    for (const key of tabs) {
      expect(isMembersAppFeatureEnabled({ membersAppFeatures: { [key]: false } }, key)).toBe(false);
      expect(isMembersAppFeatureEnabled({ membersAppFeatures: { [key]: 'false' } }, key)).toBe(true);
    }
  });

  it('accepts the three keys in a theme', () => {
    expect(validateMembersAppFeatures({ showPurchases: false, showPayments: true, showProfessionalServices: false })).toBeNull();
  });
});

describe('a My Products section needs both the theme and the global flag (#3728)', () => {
  const allFlagsOn = () => true;

  it('shows every tab with nothing configured', () => {
    expect(myProductsSections(null, allFlagsOn)).toEqual({ services: true, payments: true, purchases: true });
    expect(membershipTabs(true, myProductsSections(null, allFlagsOn))).toEqual(['products', 'services', 'payments', 'purchases']);
  });

  it('drops a tab the theme turns off', () => {
    const sections = myProductsSections({ membersAppFeatures: { showPayments: false } }, allFlagsOn);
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

describe('the plan overview\'s Billing Event Simulation is off unless the theme stores true (#3982)', () => {
  it.each([
    [null], [undefined], [{}], [defaultTokens()],
    [{ membersAppFeatures: {} }],
    [{ membersAppFeatures: { showBillingEventSimulation: false } }],
    [{ membersAppFeatures: { showBillingEventSimulation: 'true' } }],
  ])('off for %j', (tokens) => {
    expect(isMembersAppFeatureEnabled(tokens, 'showBillingEventSimulation')).toBe(false);
    expect(showsBillingEventSimulation(tokens)).toBe(false);
  });

  it('on when stored true, and accepted by the theme validation', () => {
    const tokens = { membersAppFeatures: { showBillingEventSimulation: true } };
    expect(showsBillingEventSimulation(tokens)).toBe(true);
    expect(validateTokens(tokens)).toBeNull();
  });

  it('empties the overview\'s simulation through the toggle and nothing else', () => {
    const page = read('apps/member/src/app/[locale]/membership/page.tsx');
    expect(page).toMatch(/simulation: !showsBillingEventSimulation\(theme\?\.tokens\) \? \[\] : o\.simulation\.dates\.map/);
  });
});
