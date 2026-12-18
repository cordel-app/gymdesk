'use client';

import { useEffect } from 'react';
import { SignIn, useAuth } from '@clerk/nextjs';
import { useApp } from '@/context/AppContext';
import { brandingLogo, brandingShowsName } from '@/lib/mobileApp';
import { useNativeAppleSignIn } from '@/lib/useNativeAppleSignIn';
import { useNativeGoogleSignIn } from '@/lib/useNativeGoogleSignIn';
import { memberTheme, noticeStyle, safeArea } from '@/lib/memberChrome';
import { SIGN_IN_LANDING_DELAY_MS, signInLandingPath } from '@/lib/signInLanding';
import { useLocale, useTranslations } from 'next-intl';

/**
 * What `appearance` hides in the app **when the native Google sheet is not
 * available** (a build with no Google client ids): Clerk's Google button in both
 * shapes — a redirect cannot work there, so a button that tries it is worse than
 * none — and the divider with it, since nothing is left inside the card for an
 * "or" to separate. When the native sheet *is* available Clerk's button stays, and
 * `onClickCapture` below swaps its action (#1077), so the app and the web show the
 * same screen.
 */
const NO_NATIVE_GOOGLE_ELEMENTS = {
  socialButtonsBlockButton__google: { display: 'none' },
  socialButtonsIconButton__google: { display: 'none' },
  dividerRow: { display: 'none' },
} as const;

/**
 * Clerk's own Apple button, hidden inside the app **when the native Apple sheet is
 * not available** (Android, or an iOS build without `NEXT_PUBLIC_APPLE_SIGN_IN`):
 * Clerk's redirect would leave the app for the browser and the session would never
 * come back. Where the sheet is available the button stays and a tap on it runs the
 * sheet (`swapForNative` below): App Review refused a separate Apple button below
 * the card, because Sign in with Apple must look equivalent to the other login
 * buttons (guideline 4). The web keeps it, since a redirect works there.
 */
const NATIVE_APPLE_ELEMENTS = {
  socialButtonsBlockButton__apple: { display: 'none' },
  socialButtonsIconButton__apple: { display: 'none' },
} as const;

/** #4636: Clerk's own header, hidden in a gym's own app, which draws the gym's instead. */
const GYM_APP_HEADER_ELEMENTS = {
  logoBox: { display: 'none' },
  headerTitle: { display: 'none' },
  headerSubtitle: { display: 'none' },
};

/**
 * #1073 (mobile app WP2), #1077: inside the native shell a tap on Clerk's own
 * "Continue with Google" runs the **native sheet** instead of Clerk's redirect
 * (`useNativeGoogleSignIn`), which would leave the app for Safari. The button itself
 * is Clerk's, so the web and the app look identical. The swap is a capture-phase
 * click handler on the wrapper that stops the click before Clerk's own handler sees
 * it; on the web `native` is false and the handler does nothing.
 */
export default function SignInPage() {
  const t = useTranslations('native');
  const tApp = useTranslations('app_lock');
  const locale = useLocale();
  const { isSignedIn } = useAuth();
  const google = useNativeGoogleSignIn();
  const apple = useNativeAppleSignIn();
  const native = google.native;
  const nativeElements = {
    ...(google.available ? {} : NO_NATIVE_GOOGLE_ELEMENTS),
    ...(apple.available ? {} : NATIVE_APPLE_ELEMENTS),
  };
  // #4636: in a gym's own app the screen is the gym's — its logo and name above
  // the card, in place of Clerk's own logo and "Sign in to …" title.
  const { appBranding } = useApp();
  const logo = brandingLogo(appBranding);
  const elements = appBranding
    ? { ...(native ? nativeElements : {}), ...GYM_APP_HEADER_ELEMENTS }
    : (native ? nativeElements : undefined);

  // Once signed in, `<SignIn>` draws nothing and Clerk navigates away. If that has not
  // unmounted this page in time, leave with a full page load (lib/signInLanding.ts).
  useEffect(() => {
    if (!isSignedIn) return;
    const timer = setTimeout(
      () => window.location.replace(signInLandingPath(locale, window.location.href)),
      SIGN_IN_LANDING_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [isSignedIn, locale]);

  function swapForNative(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement | null;
    const provider = google.available && target?.closest?.('.cl-socialButtonsBlockButton__google, .cl-socialButtonsIconButton__google')
      ? google
      : apple.available && target?.closest?.('.cl-socialButtonsBlockButton__apple, .cl-socialButtonsIconButton__apple')
        ? apple
        : null;
    if (!provider) return;
    e.preventDefault();
    e.stopPropagation();
    void provider.signIn();
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
        // The sign-in screen renders before `TopBar` exists (it returns null
        // here), so it reserves its own insets.
        padding: `calc(24px + ${safeArea.top}) 24px calc(24px + ${safeArea.bottom})`,
        background: memberTheme.pageBackground,
      }}
    >
      <div style={{ display: 'contents' }} onClickCapture={swapForNative}>
        {appBranding && (
          <header style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center' }}>
            {logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt={appBranding.gymName} style={{ maxWidth: 220, maxHeight: 96, objectFit: 'contain' }} />
            )}
            {brandingShowsName(appBranding) && (
              <h1 style={{ margin: 0, fontSize: 22, color: memberTheme.title1, fontFamily: memberTheme.title1Font }}>
                {appBranding.gymName}
              </h1>
            )}
            <p style={{ margin: 0, fontSize: 15, color: memberTheme.textMuted }}>{tApp('sign_in_subtitle')}</p>
          </header>
        )}
        <SignIn appearance={elements ? { elements } : undefined} />
      </div>
      {isSignedIn && (
        <p role="status" style={{ margin: 0, fontSize: 15, color: memberTheme.textMuted }}>{t('loading')}</p>
      )}
      <div style={{ width: '100%', maxWidth: 400, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {google.failed && (
          <p style={{ ...noticeStyle('error'), margin: 0 }}>
            {t('google_failed')}
            {/* #1285: the cause. Clerk's own messages are written for the person reading them, and dev has no APP_ENV_LABEL to gate on. */}
            {google.detail && (
              <small style={{ display: 'block', marginTop: 6, opacity: 0.8, wordBreak: 'break-word' }}>{google.detail}</small>
            )}
          </p>
        )}
        {apple.failed && (
          <p style={{ ...noticeStyle('error'), margin: 0 }}>
            {apple.notInvited ? t('apple_not_invited') : t('apple_failed')}
            {!apple.notInvited && apple.detail && (
              <small style={{ display: 'block', marginTop: 6, opacity: 0.8, wordBreak: 'break-word' }}>{apple.detail}</small>
            )}
          </p>
        )}
      </div>
    </main>
  );
}
