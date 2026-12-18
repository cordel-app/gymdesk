/**
 * #4636 — the Members App inside a gym's own native app (stage 2 of
 * docs/mobile-app.md; the API half is #4629).
 *
 * Pure, for `lib/native.ts`'s reason: no React, no plugin import, no `t()`. The
 * one place that decides, from the app id the shell reports and what the API
 * answers about it:
 *   - what branding the app shows before anyone signs in;
 *   - whether a signed-in person is a member of the app's gym;
 *   - which URL scheme "Open in the app" uses for an invitation.
 *
 * An app no gym owns (the generic Cordel Fitness app, any browser) has no
 * branding: every answer below is then exactly what the app did before.
 */

/** The header the API reads to keep a gym's app on its gym (#4629). */
export const MOBILE_APP_HEADER = 'x-mobile-app-id';

export interface MobileAppBrandingTheme {
  logo_url: string | null;
  logo_symbol_url: string | null;
  logo_contains_gym_name: boolean;
  tokens: Record<string, unknown> | null;
}

/** What `GET /public/mobile-apps/:appId/branding` says about a gym's app. */
export interface MobileAppBranding {
  gymId: string;
  gymName: string;
  scheme: string | null;
  theme: MobileAppBrandingTheme;
}

/** The proxy path of the branding read for an app id. */
export function brandingPath(appId: string): string {
  return `/public/mobile-apps/${encodeURIComponent(appId)}/branding`;
}

/** The proxy path of the scheme read for an invitation's gym. */
export function gymAppPath(gymId: string): string {
  return `/public/mobile-apps/by-gym/${encodeURIComponent(gymId)}`;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** The branding of a 200 body, or null when the body is not one. */
export function brandingFromBody(body: unknown): MobileAppBranding | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, any>;
  const gymId = text(b.gym_id);
  const gymName = text(b.gym_name);
  if (!gymId || !gymName) return null;
  const theme = (b.theme && typeof b.theme === 'object') ? b.theme : {};
  return {
    gymId,
    gymName,
    scheme: text(b.mobile_app_scheme),
    theme: {
      logo_url: text(theme.logo_url),
      logo_symbol_url: text(theme.logo_symbol_url),
      logo_contains_gym_name: theme.logo_contains_gym_name === true,
      tokens: theme.tokens && typeof theme.tokens === 'object' ? theme.tokens : null,
    },
  };
}

/** The logo the sign-in screen shows: the full logo, else the symbol, else none. */
export function brandingLogo(branding: MobileAppBranding | null): string | null {
  return branding ? (branding.theme.logo_url ?? branding.theme.logo_symbol_url) : null;
}

/**
 * Whether the gym's name is written beside the logo: always without a logo,
 * never when the logo already spells it.
 */
export function brandingShowsName(branding: MobileAppBranding | null): boolean {
  if (!branding) return false;
  return !brandingLogo(branding) || !branding.theme.logo_contains_gym_name;
}

/**
 * A signed-in person is not a member of the app's gym when the app belongs to a
 * gym and the API lists no gym for them (`GET /me/gyms` lists only the app's
 * gym, #4629). Signed out, still loading or in an app no gym owns: never.
 */
export function isNotAppMember(input: {
  branding: MobileAppBranding | null;
  signedIn: boolean;
  loading: boolean;
  gymCount: number;
  /** The page's path (`/{locale}/…`): the sign-in and invitation pages are exempt. */
  pathname: string;
}): boolean {
  return !!input.branding && input.signedIn && !input.loading && input.gymCount === 0
    && !isAppLockExemptPath(input.pathname);
}

/**
 * The pages where a person not (yet) in the gym must still get through: signing
 * in and redeeming the invitation that makes them a member of it.
 */
const APP_LOCK_EXEMPT_SEGMENTS = new Set(['link', 'sign-in', 'sign-up']);

export function isAppLockExemptPath(pathname: string): boolean {
  const section = pathname.split('/').filter(Boolean)[1] ?? '';
  return APP_LOCK_EXEMPT_SEGMENTS.has(section);
}
