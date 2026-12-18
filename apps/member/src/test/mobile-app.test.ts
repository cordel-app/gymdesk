// #4636: the Members App inside a gym's own native app (pure half).

import { describe, expect, it } from 'vitest';
import {
  brandingFromBody, brandingLogo, brandingPath, brandingShowsName, gymAppPath, isAppLockExemptPath, isNotAppMember,
  type MobileAppBranding,
} from '../lib/mobileApp';

const body = {
  gym_id: '11111111-1111-1111-1111-111111111111',
  gym_name: 'EFORGE Training Club',
  mobile_app_scheme: 'com.eforge.app',
  theme: { logo_url: 'https://cdn.example/logo.webp', logo_symbol_url: null, logo_contains_gym_name: true, tokens: { colors: {} } },
};

function branding(theme: Partial<MobileAppBranding['theme']> = {}): MobileAppBranding {
  const b = brandingFromBody(body)!;
  return { ...b, theme: { ...b.theme, ...theme } };
}

describe('brandingFromBody', () => {
  it('reads the API body', () => {
    expect(brandingFromBody(body)).toEqual({
      gymId: body.gym_id,
      gymName: 'EFORGE Training Club',
      scheme: 'com.eforge.app',
      theme: { logo_url: 'https://cdn.example/logo.webp', logo_symbol_url: null, logo_contains_gym_name: true, tokens: { colors: {} } },
    });
  });

  it('is null for anything that is not a branding', () => {
    expect(brandingFromBody(null)).toBeNull();
    expect(brandingFromBody({ error: 'App not found' })).toBeNull();
    expect(brandingFromBody({ gym_id: 'x', gym_name: '' })).toBeNull();
  });

  it('tolerates a gym with no theme and no scheme', () => {
    expect(brandingFromBody({ gym_id: 'x', gym_name: 'G' })).toMatchObject({
      scheme: null,
      theme: { logo_url: null, logo_symbol_url: null, logo_contains_gym_name: false, tokens: null },
    });
  });
});

describe('the sign-in header', () => {
  it('shows the logo, else the symbol, else none', () => {
    expect(brandingLogo(branding())).toBe('https://cdn.example/logo.webp');
    expect(brandingLogo(branding({ logo_url: null, logo_symbol_url: 'https://cdn.example/s.webp' }))).toBe('https://cdn.example/s.webp');
    expect(brandingLogo(branding({ logo_url: null }))).toBeNull();
    expect(brandingLogo(null)).toBeNull();
  });

  it('writes the name unless the logo already spells it', () => {
    expect(brandingShowsName(branding())).toBe(false);
    expect(brandingShowsName(branding({ logo_contains_gym_name: false }))).toBe(true);
    expect(brandingShowsName(branding({ logo_url: null }))).toBe(true);
    expect(brandingShowsName(null)).toBe(false);
  });
});

describe('isNotAppMember', () => {
  const base = { branding: branding(), signedIn: true, loading: false, gymCount: 0, pathname: '/en' };

  it('is true for a signed-in person the app\'s gym does not list', () => {
    expect(isNotAppMember(base)).toBe(true);
    expect(isNotAppMember({ ...base, pathname: '/es/membership' })).toBe(true);
  });

  it('is false in an app no gym owns, signed out, while loading or for a member', () => {
    expect(isNotAppMember({ ...base, branding: null })).toBe(false);
    expect(isNotAppMember({ ...base, signedIn: false })).toBe(false);
    expect(isNotAppMember({ ...base, loading: true })).toBe(false);
    expect(isNotAppMember({ ...base, gymCount: 1 })).toBe(false);
  });

  it('never stops someone signing in or redeeming an invitation', () => {
    for (const path of ['/en/link', '/ca/sign-in', '/es/sign-in/factor-one', '/en/sign-up']) {
      expect(isAppLockExemptPath(path)).toBe(true);
      expect(isNotAppMember({ ...base, pathname: path })).toBe(false);
    }
    expect(isAppLockExemptPath('/en/linked-accounts')).toBe(false);
  });
});

it('builds the proxy paths with the ids encoded', () => {
  expect(brandingPath('com.eforge.app')).toBe('/public/mobile-apps/com.eforge.app/branding');
  expect(gymAppPath('a/b')).toBe('/public/mobile-apps/by-gym/a%2Fb');
});
