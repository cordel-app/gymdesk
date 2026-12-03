// #3836 — a Members App section page is painted by its own section image only
// when the Theme opts it in; otherwise by the General background image, then by
// the Members App Background Color. Validation, the resolution rule and the
// three mirrors in step.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  SECTION_BACKGROUND_SLOTS,
  validateMembersSectionBackgrounds,
} from '../domain/membersSectionBackgrounds';
import { MEMBER_IMAGE_SLOTS } from '../domain/themeMemberImages';
import { defaultTokens, validateTokens } from '../domain/themeTokens';
import {
  SECTION_BACKGROUND_SLOTS as MEMBER_SLOTS,
  pageBackgroundUrl,
  usesSectionBackground,
} from '../../../apps/member/src/lib/membersBackground';
import {
  SECTION_BACKGROUND_SLOTS as ADMIN_SLOTS,
  isSectionBackgroundEnabled,
  withSectionBackground,
} from '../../../apps/admin/src/lib/membersSectionBackgrounds';

const repo = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

const IMAGES = {
  training_url: 'https://r2/training.png',
  calendar_url: 'https://r2/calendar.png',
  background_url: 'https://r2/background.png',
};

describe('membersSectionBackgrounds validation', () => {
  it('accepts an absent, empty or well-formed map', () => {
    expect(validateTokens(defaultTokens())).toBeNull();
    expect(validateMembersSectionBackgrounds(undefined)).toBeNull();
    expect(validateMembersSectionBackgrounds({})).toBeNull();
    expect(validateTokens({ ...defaultTokens(), membersSectionBackgrounds: { training: true, calendar: false } })).toBeNull();
  });

  it('refuses the General background, a card-only slot, an unknown key, a non-boolean or a non-object', () => {
    expect(validateMembersSectionBackgrounds({ background: true })).toMatch(/not a Members App section/);
    expect(validateMembersSectionBackgrounds({ next_bookings: true })).toMatch(/not a Members App section/);
    expect(validateMembersSectionBackgrounds({ nope: true })).toMatch(/not a Members App section/);
    expect(validateMembersSectionBackgrounds({ training: 'yes' })).toMatch(/must be a boolean/);
    expect(validateTokens({ ...defaultTokens(), membersSectionBackgrounds: [] })).toMatch(/must be an object/);
  });

  it('names only slots the API stores images for', () => {
    for (const slot of SECTION_BACKGROUND_SLOTS) expect(MEMBER_IMAGE_SLOTS).toContain(slot);
  });
});

describe('which image paints a section page', () => {
  it('uses the General background by default, even when the section has an image', () => {
    expect(pageBackgroundUrl(IMAGES, {}, '/en/training')).toBe(IMAGES.background_url);
    expect(pageBackgroundUrl(IMAGES, null, '/en/calendar')).toBe(IMAGES.background_url);
  });

  it('uses the section image when the Theme opts the section in', () => {
    const tokens = { membersSectionBackgrounds: { training: true, calendar: true } };
    expect(pageBackgroundUrl(IMAGES, tokens, '/en/training/2026-12-03')).toBe(IMAGES.training_url);
    expect(pageBackgroundUrl(IMAGES, tokens, '/es/calendar')).toBe(IMAGES.calendar_url);
    // Another section is not affected by one section's choice.
    expect(pageBackgroundUrl(IMAGES, tokens, '/en/nutrition')).toBe(IMAGES.background_url);
  });

  it('falls back to the General background when an opted-in section has no image', () => {
    const tokens = { membersSectionBackgrounds: { nutrition: true } };
    expect(pageBackgroundUrl(IMAGES, tokens, '/en/nutrition')).toBe(IMAGES.background_url);
  });

  it('falls back to the colour (null) when neither image applies', () => {
    const tokens = { membersSectionBackgrounds: { nutrition: true } };
    expect(pageBackgroundUrl({ training_url: IMAGES.training_url }, tokens, '/en/nutrition')).toBeNull();
    expect(pageBackgroundUrl({ training_url: IMAGES.training_url }, {}, '/en/training')).toBeNull();
    expect(pageBackgroundUrl(null, {}, '/en')).toBeNull();
  });

  it('reads only a stored true, and never for the General background', () => {
    expect(usesSectionBackground({ membersSectionBackgrounds: { training: 'true' } }, 'training')).toBe(false);
    expect(usesSectionBackground({ membersSectionBackgrounds: { background: true } }, 'background')).toBe(false);
    expect(usesSectionBackground({ membersSectionBackgrounds: { bookings: true } }, 'bookings')).toBe(true);
  });

  it('paints each section route from its own slot when opted in', () => {
    const all = { membersSectionBackgrounds: Object.fromEntries(SECTION_BACKGROUND_SLOTS.map((s) => [s, true])) };
    const images = Object.fromEntries(SECTION_BACKGROUND_SLOTS.map((s) => [`${s}_url`, `https://r2/${s}.png`]));
    expect(pageBackgroundUrl(images, all, '/en/schedule')).toBe('https://r2/bookings.png');
    expect(pageBackgroundUrl(images, all, '/en/membership')).toBe('https://r2/membership.png');
    expect(pageBackgroundUrl(images, all, '/en/goals')).toBe('https://r2/personal_goals.png');
  });
});

describe('the three mirrors and the editor', () => {
  it('declare the same slots', () => {
    expect([...MEMBER_SLOTS]).toEqual([...SECTION_BACKGROUND_SLOTS]);
    expect([...ADMIN_SLOTS]).toEqual([...SECTION_BACKGROUND_SLOTS]);
  });

  it('stores only true and removes the key (and the empty map) when unchecked', () => {
    const on = withSectionBackground({} as any, 'training', true);
    expect(on.membersSectionBackgrounds).toEqual({ training: true });
    expect(isSectionBackgroundEnabled(on, 'training')).toBe(true);
    const off = withSectionBackground(on, 'training', false);
    expect(off).not.toHaveProperty('membersSectionBackgrounds');
    expect(validateTokens({ ...defaultTokens(), ...on })).toBeNull();
  });

  it('is drawn under each section image by both Theme screens, and read by the page background', () => {
    const editor = read('apps/admin/src/components/ThemeMembersImagesEditor.tsx');
    expect(editor).toContain("t('members_image_use_as_background')");
    for (const page of ['apps/admin/src/app/[locale]/themes/page.tsx', 'apps/admin/src/app/[locale]/system/themes/page.tsx']) {
      expect(read(page)).toContain('onTokensChange={updateTokens}');
    }
    expect(read('apps/member/src/components/MembersBackground.tsx')).toContain('pageBackgroundUrl(');
    for (const locale of ['en', 'es', 'ca']) {
      const json = read(`apps/admin/locales/base/${locale}.json`);
      expect(json.match(/"members_image_use_as_background"/g)?.length).toBe(2);
    }
  });
});
