/**
 * #4473 — the site root is not a page. `/` and a bare `/{locale}` send the
 * visitor straight to that locale's Home (`/{locale}/home`); the sign-in card
 * and the stale dashboard that used to render there are gone.
 *
 * This module is the **decision** half and is pure (no `next/server`), so the
 * rule is assertable without a server; `middleware.ts` applies it.
 *
 * - `/` has no locale of its own. next-intl negotiates one (its cookie, then
 *   `Accept-Language`, then the default) and answers with a redirect to the
 *   bare `/{locale}`; the middleware rewrites that redirect's target with
 *   {@link localizedHomePath}, so the visitor gets one hop, not two.
 * - A bare `/{locale}` (with or without a trailing slash) is redirected here
 *   directly, keeping the query string.
 * - The redirect is **relative to the request's own host**: `/es` on the
 *   `dev` admin (`admin.vdicube.com`) lands on `admin.vdicube.com/es/home`,
 *   and on `pro` (`fitness.cordel.tech`, the admin app's own host there) on
 *   `fitness.cordel.tech/es/home`. No host is hard-coded, so an environment
 *   never sends its users to another environment's admin.
 * - It cannot loop: the target always has a second segment, which this rule
 *   never matches. Authentication is unchanged: `/{locale}/home` is protected,
 *   so a signed-out visitor is sent on to sign-in by `auth.protect()` and
 *   comes back to Home afterwards.
 */

/** The admin app's locales, in next-intl's order; the first is the default. */
export const ADMIN_LOCALES = ['en', 'es', 'ca'] as const;

/** The admin app's default locale. */
export const ADMIN_DEFAULT_LOCALE = ADMIN_LOCALES[0];

/** The Home route of a locale. */
export function homePathFor(locale: string): string {
  return `/${locale}/home`;
}

/**
 * The Home path a bare-locale pathname (`/es`, `/es/`) redirects to, or
 * `null` when the pathname is anything else — including `/` (whose locale is
 * next-intl's to negotiate) and an unsupported locale (`/fr`).
 */
export function localizedHomePath(pathname: string): string | null {
  const match = /^\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  const locale = match[1];
  return (ADMIN_LOCALES as readonly string[]).includes(locale) ? homePathFor(locale) : null;
}
