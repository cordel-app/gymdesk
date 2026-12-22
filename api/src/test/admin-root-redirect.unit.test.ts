// #4473 — the admin site root is not a page: `/` and a bare `/{locale}` go to
// that locale's Home, and the sign-in card that used to render there is gone.
//
// In the API suite because CI runs `npm test` in `api/` only (#1009's reason).
// The rule is the admin's pure `lib/rootRedirect.ts`, asserted directly; the
// wiring in `proxy.ts` and the route's fallback are pinned by scanning.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ADMIN_DEFAULT_LOCALE,
  ADMIN_LOCALES,
  localizedHomePath,
} from '../../../apps/admin/src/lib/rootRedirect';

const ADMIN = join(__dirname, '..', '..', '..', 'apps', 'admin', 'src');
const read = (...p: string[]) => readFileSync(join(ADMIN, ...p), 'utf8');

/** Source with comment lines dropped, so prose cannot satisfy a rule about code. */
function code(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');
}

describe('#4473 localized Home redirect (pure rule)', () => {
  it('sends a bare locale to its Home, with or without a trailing slash', () => {
    expect(localizedHomePath('/es')).toBe('/es/home');
    expect(localizedHomePath('/es/')).toBe('/es/home');
    expect(localizedHomePath('/en')).toBe('/en/home');
    expect(localizedHomePath('/ca')).toBe('/ca/home');
  });

  it('covers every admin locale, English first as the default', () => {
    expect([...ADMIN_LOCALES]).toEqual(['en', 'es', 'ca']);
    expect(ADMIN_DEFAULT_LOCALE).toBe('en');
    for (const locale of ADMIN_LOCALES) expect(localizedHomePath(`/${locale}`)).toBe(`/${locale}/home`);
  });

  it('cannot loop: its own target, and every deeper path, is left alone', () => {
    for (const locale of ADMIN_LOCALES) expect(localizedHomePath(`/${locale}/home`)).toBeNull();
    expect(localizedHomePath('/es/members')).toBeNull();
    expect(localizedHomePath('/es/sign-in')).toBeNull();
  });

  it('leaves `/` to next-intl (which negotiates the locale) and ignores unsupported locales', () => {
    expect(localizedHomePath('/')).toBeNull();
    expect(localizedHomePath('')).toBeNull();
    expect(localizedHomePath('/fr')).toBeNull();
    expect(localizedHomePath('/privacy')).toBeNull();
  });
});

describe('#4473 wiring', () => {
  const middleware = code(read('proxy.ts'));

  it('remembers the language for a year, the language picker included', () => {
    // next-intl 4 alone writes a session cookie, and only on a full page load.
    expect(middleware).toMatch(/LOCALE_COOKIE = \{ maxAge: 60 \* 60 \* 24 \* 365 \}/);
    expect(middleware).toMatch(/localeCookie: LOCALE_COOKIE/);
    expect(middleware).toMatch(/response\.cookies\.set\('NEXT_LOCALE', locale/);
  });
  const page = code(read('app', '[locale]', 'page.tsx'));

  it('the middleware redirects a bare locale before auth.protect(), on the same host', () => {
    const redirectAt = middleware.indexOf('localizedHomePath(req.nextUrl.pathname)');
    const protectAt = middleware.indexOf('auth.protect()');
    expect(redirectAt).toBeGreaterThan(-1);
    expect(redirectAt).toBeLessThan(protectAt);
    expect(middleware).toContain('req.nextUrl.clone()');
    expect(middleware).not.toMatch(/https?:\/\//);
  });

  it("the middleware points next-intl's `/` redirect straight at Home", () => {
    expect(middleware).toMatch(/response\.headers\.get\('location'\)/);
    expect(middleware).toMatch(/localizedHomePath\(target\.pathname\)/);
  });

  it('next-intl and the rule share one locale list', () => {
    expect(middleware).toContain('locales: [...ADMIN_LOCALES]');
    expect(middleware).toContain('defaultLocale: ADMIN_DEFAULT_LOCALE');
  });

  it('the locale root renders no form: it only redirects to Home', () => {
    expect(page).toMatch(/localizedHomePath\(`\/\$\{locale\}`\)/);
    expect(page).toMatch(/redirect\(home\)/);
    expect(page).not.toMatch(/<button|<form|sign-in/);
  });

  // Clerk rewrites a signed-out non-document request to `/clerk_<ts>`, which
  // renders this route with that as the "locale": it must stay a 404.
  it('the locale root 404s an unsupported segment instead of redirecting it', () => {
    expect(localizedHomePath('/clerk_1797371425351')).toBeNull();
    expect(page).toMatch(/if \(!home\) notFound\(\)/);
  });
});
