'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useClerk } from '@clerk/nextjs';
import { appleIdToken, appleNativeConfig, googleSignInNonce, isAppleSheetCancelled, isSignUpRestricted, nativePlatform, signInErrorDetail } from '@/lib/native';
import { signInWithAppleToken } from '@/lib/nativeSignIn';
import { loadSocialLogin } from '@/lib/nativePlugins';
import { useIsNative } from '@/lib/useIsNative';
import { memberTheme, noticeStyle, secondaryButtonStyle } from '@/lib/memberChrome';

/**
 * #1075 (mobile app WP3b) — "Continue with Apple" **inside the iOS app**.
 *
 * App Store guideline 4.8 asks for an equivalent privacy-preserving login when
 * the app offers a third-party one (Google), and this is that option. It is
 * the app's own button and obeys WP2's rules (the Google action is `useNativeGoogleSignIn`).
 *
 * **It does not exist on the web, on Android, or in a build that cannot use it.**
 * `appleNativeConfig()` answers `null` unless the platform is iOS and the
 * deployment turned `NEXT_PUBLIC_APPLE_SIGN_IN` on, and a `null` config renders
 * nothing: a member keeps the ordinary form rather than a control that fails.
 *
 * **A cancelled sheet is not an error.** No token means the member dismissed it.
 *
 * **Clerk is handed the token and nothing else**, through
 * `signInWithAppleToken()` — the one function the spike may change. A member who
 * chose *Hide My Email* arrives with a relay address; they are linked by the
 * invitation's member id (`POST /me/link`, #1075 stage 1), not by that address.
 */
export function NativeAppleButton() {
  const native = useIsNative();
  const t = useTranslations('native');
  const clerk = useClerk();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [notInvited, setNotInvited] = useState(false);

  const platform = native ? nativePlatform() : null;
  const config = appleNativeConfig(
    { NEXT_PUBLIC_APPLE_SIGN_IN: process.env.NEXT_PUBLIC_APPLE_SIGN_IN },
    platform,
  );

  if (!native || !config) return null;

  async function signIn() {
    if (busy) return;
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
      await signInWithAppleToken(clerk, token, () => window.location.assign(`/${locale}`));
    } catch (err) {
      // A dismissed sheet arrives as error 1001: nothing happened, so no notice.
      if (isAppleSheetCancelled(err)) return;
      // Same notice for every cause; the cause is logged and kept beside it, as
      // the Google flow does, because the device test is where it is first read.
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <button
        type="button"
        onClick={signIn}
        disabled={busy}
        style={{
          ...secondaryButtonStyle,
          background: memberTheme.secondaryButton,
          padding: '12px 16px',
          fontSize: 15,
          fontWeight: 600,
          opacity: busy ? 0.6 : 1,
          cursor: busy ? 'default' : 'pointer',
        }}
      >
        {busy ? t('signing_in') : t('continue_with_apple')}
      </button>
      {failed && (
        <p style={{ ...noticeStyle('error'), margin: 0 }}>
          {notInvited ? t('apple_not_invited') : t('apple_failed')}
          {!notInvited && detail ? <span style={{ display: 'block', fontSize: 12, marginTop: 4 }}>{detail}</span> : null}
        </p>
      )}
    </div>
  );
}
