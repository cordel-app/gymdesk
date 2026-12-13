// Where the sign-in page goes when a session exists but the page is still on screen.
//
// Clerk's `<SignIn>` draws nothing once the person is signed in and leaves the page with
// a client-side navigation. In the iOS app that navigation was seen never to land: the
// session existed, yet the screen stayed blank until the app was closed and opened again.
// The sign-in page therefore falls back to a full page load, which is what reopening the
// app does. Pure: no React, no `window`.

/** How long Clerk's own navigation is given before the page leaves by itself. */
export const SIGN_IN_LANDING_DELAY_MS = 2000;

/**
 * The page to load: the `redirect_url` sign-in was opened with (#3859's account link),
 * only when it is on this same origin and is not sign-in itself, else the app's home.
 */
export function signInLandingPath(locale: string, currentHref: string): string {
  const home = `/${locale}`;
  try {
    const current = new URL(currentHref);
    const requested = current.searchParams.get('redirect_url');
    if (!requested) return home;
    const target = new URL(requested, current.origin);
    if (target.origin !== current.origin) return home;
    if (/^\/[^/]+\/sign-in(\/|$)/.test(target.pathname)) return home;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return home;
  }
}
