'use client';

import { useState } from 'react';
import { useClerk } from '@clerk/nextjs';
import { useLocale } from 'next-intl';
import { signInLandingPath } from '@/lib/signInLanding';
import { appleIdToken, appleNativeConfig, googleSignInNonce, isAppleSheetCancelled, isSignUpRestricted, nativePlatform, signInErrorDetail } from '@/lib/native';
import { signInWithAppleToken } from '@/lib/nativeSignIn';
import { loadSocialLogin } from '@/lib/nativePlugins';
import { useIsNative } from '@/lib/useIsNative';

/**
 * #1075 (mobile app WP3b), reshaped after App Review (guideline 4) — the **action**
 * behind "Continue with Apple" inside the iOS app, with no button of its own.
 *
 * App Store guideline 4.8 asks for an equivalent privacy-preserving login beside
 * Google, and App Review refused build 52 because our own Apple button sat below
 * Clerk's card in a different style: Sign in with Apple must look like an
 * equivalent of the other login buttons. So Clerk's own Apple button stays, in the
 * card beside Google's, and the page swaps what a tap on it does for this — the
 * same shape as `useNativeGoogleSignIn()`. Clerk's redirect would leave the app.
 *
 * **It is available only on iOS, and only when the build turned it on**
 * (`appleNativeConfig()`, `NEXT_PUBLIC_APPLE_SIGN_IN`). When it is not, the page
 * hides Clerk's Apple button in the app: Android has no native Apple sheet.
 *
 * **A cancelled sheet is not an error.** No token, or error 1001, means the member
 * dismissed it.
 *
 * **Clerk is handed the token and nothing else**, through `signInWithAppleToken()`.
 * A member who chose *Hide My Email* arrives with a relay address; they are linked
 * by the invitation's member id (`POST /me/link`), not by that address.
 */
export function useNativeAppleSignIn() {
  const native = useIsNative();
  const clerk = useClerk();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [notInvited, setNotInvited] = useState(false);

  const config = appleNativeConfig(
    { NEXT_PUBLIC_APPLE_SIGN_IN: process.env.NEXT_PUBLIC_APPLE_SIGN_IN },
    native ? nativePlatform() : null,
  );
  const available = native && config !== null;

  async function signIn() {
    if (!config || busy) return;
    setFailed(false);
    setDetail(null);
    setNotInvited(false);
    setBusy(true);
    try {
      const socialLogin = (await loadSocialLogin())?.plugin ?? null;
      if (!socialLogin) {
        setFailed(true);
        return;
      }
      await socialLogin.initialize({ apple: {} });
      // A fresh nonce per attempt, as the Google flow does (#1285).
      const result = await socialLogin.login({ provider: 'apple', options: { nonce: googleSignInNonce() } });
      const token = appleIdToken(result);
      // No token means the member dismissed the sheet — nothing happened.
      if (!token) return;
      await signInWithAppleToken(clerk, token, () => window.location.assign(signInLandingPath(locale, window.location.href)));
    } catch (err) {
      // A dismissed sheet arrives as error 1001: nothing happened, so no notice.
      if (isAppleSheetCancelled(err)) return;
      console.error('Native Apple sign-in failed', err);
      if (isSignUpRestricted(err)) {
        // An Apple ID that matches no member: not a fault, so no technical detail.
        setNotInvited(true);
      } else {
        setDetail(signInErrorDetail(err));
      }
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return { available, busy, failed, detail, notInvited, signIn };
}
