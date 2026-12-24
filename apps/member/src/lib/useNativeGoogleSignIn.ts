'use client';

import { useEffect, useState } from 'react';
import { useClerk } from '@clerk/nextjs';
import { useLocale } from 'next-intl';
import { signInLandingPath } from '@/lib/signInLanding';
import { googleIdToken, googleNativeConfig, googleSignInNonce, nativePlatform, signInErrorDetail, type RunningApp } from '@/lib/native';
import { loadMobileAppBranding, resolveMobileAppId } from '@/lib/mobileAppIdentity';
import { loadSocialLogin } from '@/lib/nativePlugins';
import { useIsNative } from '@/lib/useIsNative';

/**
 * #1073 (mobile app WP2), reshaped by #1077 — the **action** behind "Continue with
 * Google" inside the app, with no button of its own.
 *
 * Clerk's own Google button redirects, and a redirect leaves the app (the
 * 2026-10-04 spike: iOS opens the system browser and the session lands in Safari).
 * What works is the native sheet: `@capgo/capacitor-social-login` returns a Google
 * ID token and `Clerk.authenticateWithGoogleOneTap({ token })` turns it into an
 * active session in the WebView. The sign-in page used to hide Clerk's button and
 * draw a plainer one of its own below the card, so the app and the web had two
 * different-looking login screens. Now Clerk's button stays — its logo, its label,
 * its place above the email field — and the page only **swaps what a tap on it
 * does** for this.
 *
 * Four of its answers are the rule rather than the implementation.
 *
 * **It is available only in the app, and only when it can work.** `available` is
 * false on the web (`useIsNative()` is `false` on the server and on the first
 * client render, so the web markup is the server's), and false in a build with no
 * Google client ids (`googleNativeConfig()` answers `null`). When it is false the
 * page hides Clerk's Google button in the app — a redirect cannot work there — and
 * leaves it alone on the web.
 *
 * **A cancelled sheet is not an error.** `googleIdToken()` answers `null` for a
 * result carrying no token, which is what dismissing the sheet produces, and
 * nothing is reported. Only a real failure sets `failed`.
 *
 * **Clerk is handed the token, then asked to finish.** `authenticateWithGoogleOneTap()`
 * returns a resource and does nothing else, so `handleGoogleOneTapCallback()` is what
 * activates the session and takes the member to the locale's home (#1285).
 *
 * **The ids are build-time configuration** (`docs/mobile-app.md` design rule 1),
 * never literals here.
 */
export function useNativeGoogleSignIn() {
  const native = useIsNative();
  const clerk = useClerk();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);

  // #4631: the iOS client depends on which app this is, so it is known a moment
  // after the page renders. Until then the button is not offered on iOS.
  const [app, setApp] = useState<RunningApp | null>(null);
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    void Promise.all([resolveMobileAppId(), loadMobileAppBranding()]).then(([appId, branding]) => {
      if (!cancelled) setApp({ appId, gymOwned: branding !== null });
    });
    return () => { cancelled = true; };
  }, [native]);

  const platform = native ? nativePlatform() : null;
  const config = platform === 'ios' && !app ? null : googleNativeConfig(
    {
      NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID,
      NEXT_PUBLIC_GOOGLE_IOS_CLIENT_IDS_BY_APP: process.env.NEXT_PUBLIC_GOOGLE_IOS_CLIENT_IDS_BY_APP,
      NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    },
    platform,
    app ?? undefined,
  );
  const available = native && config !== null;

  async function signIn() {
    if (!config || busy) return;
    setFailed(false);
    setDetail(null);
    setBusy(true);
    try {
      const socialLogin = (await loadSocialLogin())?.plugin ?? null;
      if (!socialLogin) {
        setFailed(true);
        return;
      }
      await socialLogin.initialize({ google: config });
      // #1285: the Google library keeps its own session in the keychain, and after
      // a Clerk logout `login()` silently returned the previous ID token with no
      // sheet. Clerk refuses a token it already exchanged (`authorization_invalid`),
      // so every attempt starts from a cleared Google session: a fresh sheet, a
      // fresh token. Best effort: there may be nothing to clear.
      try {
        await socialLogin.logout({ provider: 'google' });
      } catch {
        // nothing to clear
      }
      // #1285: a fresh nonce per attempt, as Clerk's own Android SDK does — see
      // `googleSignInNonce()`. The plugin passes it through on both platforms.
      const result = await socialLogin.login({ provider: 'google', options: { nonce: googleSignInNonce() } });
      const token = googleIdToken(result);
      // No token means the member dismissed the sheet — nothing happened.
      if (!token) return;
      // #1285: `authenticateWithGoogleOneTap()` only *returns* the sign-in (or
      // sign-up) resource; it neither activates the session nor navigates. Without
      // `handleGoogleOneTapCallback()` the page stayed on the login with no error.
      // The callback sets the session, completes a transfer to sign-up the way
      // Clerk's own Google button does, and lands on the Members App's home.
      const resource = await (clerk as any).authenticateWithGoogleOneTap({ token });
      // #4431: a deep link a signed-out member opened (`?redirect_url=…`) is
      // where they land, else home — `signInLandingPath()` decides both.
      const landing = signInLandingPath(locale, window.location.href);
      await (clerk as any).handleGoogleOneTapCallback(resource, {
        signInFallbackRedirectUrl: landing,
        signUpFallbackRedirectUrl: landing,
      });
    } catch (err) {
      // #1285: the notice is the same for every cause, so the cause is logged
      // and kept for the page to show in development builds.
      console.error('Native Google sign-in failed', err);
      setDetail(signInErrorDetail(err));
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return { native, available, busy, failed, detail, signIn };
}
