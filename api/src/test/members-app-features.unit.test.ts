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
  MEMBERS_APP_FEATURE_KEYS as MEMBER_KEYS,
  showsTodaysNutritionPlanHome,
} from '../../../apps/member/src/lib/membersAppFeatures';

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

describe('a toggle is off unless the theme stores true (#3565)', () => {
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

  it('labels the FEATURES subsection and each toggle in both theme namespaces, in every locale', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const json = JSON.parse(read(`apps/admin/locales/base/${loc}.json`));
      for (const ns of ['themes', 'gym_themes']) {
        expect(json[ns].group_members_features, `${loc}.${ns}`).toBeTruthy();
        expect(json[ns].members_feature_show_todays_nutrition_plan_home, `${loc}.${ns}`).toBeTruthy();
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
