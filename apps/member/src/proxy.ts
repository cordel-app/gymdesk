import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import createIntlMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
// #1039: the app's languages are declared once (`lib/memberLocale.ts`) — this
// middleware, the My Profile selector and the stored-preference redirect all
// read that one list, so there is no second language system (§2).
import { DEFAULT_MEMBER_LOCALE, isMemberLocale, MEMBER_LOCALES } from '@/lib/memberLocale';

// next-intl 4 makes `NEXT_LOCALE` a session cookie; a year is what it was before,
// and `/` and the payment return read it to pick the language.
const LOCALE_COOKIE = { maxAge: 60 * 60 * 24 * 365 };

const handleI18nRouting = createIntlMiddleware({
  locales: [...MEMBER_LOCALES],
  defaultLocale: DEFAULT_MEMBER_LOCALE,
  localeCookie: LOCALE_COOKIE,
});

const isPublicRoute = createRouteMatcher([
  '/:locale/sign-in(.*)',
  '/:locale/classes(.*)',
  // /link redeems a Clerk invitation ticket to establish the session in the
  // first place — the visitor is by definition unauthenticated until it runs.
  '/:locale/link(.*)',
  '/:locale',
  '/',
  '/api/proxy(.*)',
]);

export default clerkMiddleware(async (auth, req) => {
  // #1076 (mobile app WP4): the two site-association routes. The canonical
  // `/.well-known/…` paths never reach this middleware at all (the matcher below
  // excludes anything containing a dot), and the rewrite onto `/api/well-known`
  // is internal — this is for a direct request to the internal path, which must
  // answer the same file rather than a sign-in redirect or a locale prefix.
  // #4452: the PWA manifest (`/manifest.json` → `/api/manifest`) is public too.
  if (
    req.nextUrl.pathname.startsWith('/api/proxy') ||
    req.nextUrl.pathname.startsWith('/api/well-known') ||
    req.nextUrl.pathname === '/api/manifest'
  ) {
    return NextResponse.next();
  }
  if (!isPublicRoute(req)) {
    await auth.protect();
  }
  const response = handleI18nRouting(req) ?? NextResponse.next();
  // next-intl 4 only stores the language on a full page load. The language picked in
  // My Profile is applied by a client navigation, so without this the app would
  // open, and the member come back from paying, in the previous one.
  const locale = req.nextUrl.pathname.split('/')[1];
  if (isMemberLocale(locale) && req.cookies.get('NEXT_LOCALE')?.value !== locale) {
    response.cookies.set('NEXT_LOCALE', locale, { ...LOCALE_COOKIE, sameSite: 'lax' });
  }
  return response;
});

export const config = {
  // `/api/proxy/` is left out: Next buffers the body of every request that goes
  // through this file and silently cuts it at 10 MB, and exercise videos are larger.
  matcher: [
    '/((?!_next|api/proxy/|.*\\..*).*)',
    '/(api(?!/proxy/)|trpc)(.*)',
    '/__clerk/:path*',
  ],
};
