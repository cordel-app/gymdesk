import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import createIntlMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
// #1085: the one path Clerk posts its webhook to, declared beside what the
// relay forwards so the route and the rule that exempts it cannot drift.
import { CLERK_WEBHOOK_RELAY_PATH } from '@/lib/clerkWebhookRelay';
// #1086: the one prefix the GitHub Actions nightly runs call, declared beside
// what that relay forwards for the same reason.
import { INTERNAL_RUN_RELAY_PATH } from '@/lib/internalRunRelay';
// #1166: the one path Grafana's run-freshness alerts read, declared beside the
// relay for the same reason.
import { HEALTH_RUNS_RELAY_PATH } from '@/lib/healthRunsRelay';
// #1175: the one route shape gym websites post sign-ups to, declared beside
// the relay for the same reason.
import { isPublicRegistrationRelayPath } from '@/lib/publicRegistrationRelay';
// #4473: the site root and a bare `/{locale}` go straight to that locale's Home.
import { ADMIN_DEFAULT_LOCALE, ADMIN_LOCALES, localizedHomePath } from '@/lib/rootRedirect';

// next-intl 4 makes `NEXT_LOCALE` a session cookie; a year is what it was before,
// and `/` reads it to pick the language.
const LOCALE_COOKIE = { maxAge: 60 * 60 * 24 * 365 };

const handleI18nRouting = createIntlMiddleware({
  locales: [...ADMIN_LOCALES],
  defaultLocale: ADMIN_DEFAULT_LOCALE,
  localeCookie: LOCALE_COOKIE,
});

const isPublicRoute = createRouteMatcher([
  '/:locale/sign-in(.*)',
  '/:locale/sign-up(.*)',
  '/:locale/no-gym(.*)',
  '/:locale/privacy',
  '/privacy',
  '/:locale',
  '/',
  '/api/proxy(.*)',
  // #1085: Clerk authenticates by Svix signature, which the API verifies —
  // `auth.protect()` would answer it with a 401 before it ever got there.
  `${CLERK_WEBHOOK_RELAY_PATH}(.*)`,
  // #1086: the nightly runs authenticate with `X-Internal-Secret`, which the
  // API compares — `auth.protect()` would answer the workflow with a 401
  // (or a redirect) before it ever got there, and a missed billing night is a
  // day nobody is charged on.
  `${INTERNAL_RUN_RELAY_PATH}(.*)`,
  // #1166: `/health/runs` is unauthenticated by design (#782) and Grafana
  // carries no Clerk session — a 401 here would fire both freshness alerts.
  HEALTH_RUNS_RELAY_PATH,
]);

export default clerkMiddleware(async (auth, req) => {
  // All of these must also skip the i18n routing below, which would answer
  // Clerk, GitHub's runners, Grafana, gym websites (and the browser's proxy calls) with a redirect to
  // a locale prefix.
  if (
    req.nextUrl.pathname.startsWith('/api/proxy') ||
    req.nextUrl.pathname.startsWith(CLERK_WEBHOOK_RELAY_PATH) ||
    req.nextUrl.pathname.startsWith(INTERNAL_RUN_RELAY_PATH) ||
    req.nextUrl.pathname === HEALTH_RUNS_RELAY_PATH ||
    // #1175: a gym's website authenticates with its own `x-api-key`, which the
    // API compares, and carries no Clerk session. An exact shape rather than a
    // prefix, so nothing else under `/api/public` is exempt.
    isPublicRegistrationRelayPath(req.nextUrl.pathname)
  ) {
    return NextResponse.next();
  }
  // #4473: a bare `/{locale}` is not a page; it is that locale's Home. Same
  // host, query kept. Before `auth.protect()`, so a signed-out visitor is
  // judged on Home (protected → sign-in) rather than on the root.
  const home = localizedHomePath(req.nextUrl.pathname);
  if (home) {
    const target = req.nextUrl.clone();
    target.pathname = home;
    return NextResponse.redirect(target);
  }
  if (!isPublicRoute(req)) {
    await auth.protect();
  }
  const response = handleI18nRouting(req) ?? NextResponse.next();
  // #4473: on `/` next-intl negotiates the locale and redirects to the bare
  // `/{locale}`; point that redirect at Home instead, so it is one hop, and
  // keep everything else it set (its locale cookie included).
  const location = response.headers.get('location');
  if (location) {
    const target = new URL(location, req.url);
    const localizedHome = localizedHomePath(target.pathname);
    if (localizedHome) {
      target.pathname = localizedHome;
      response.headers.set('location', target.toString());
    }
  }
  // next-intl 4 only stores the language on a full page load, and the header's
  // language picker changes it with a client navigation.
  const locale = req.nextUrl.pathname.split('/')[1];
  if ((ADMIN_LOCALES as readonly string[]).includes(locale) && req.cookies.get('NEXT_LOCALE')?.value !== locale) {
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
