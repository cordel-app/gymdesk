'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useAuth, useSignUp } from '@clerk/nextjs';
import { useApiClient } from '@/lib/apiClient';
import { unregisterPushToken } from '@/lib/nativePush';
import { memberTheme, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';
import { isNative } from '@/lib/native';
import { openInAppScheme, openInAppUrl } from '@/lib/openInApp';
import { gymAppPath } from '@/lib/mobileApp';
import { invitationRedirectUrl } from '@/lib/invitationRedirect';
import { accountLinkFailure, accountLinkSignInPath, accountLinkToken, type AccountLinkFailure } from '@/lib/accountLink';

const ACTIVE_GYM_KEY = 'activeGymId';

type Phase = 'linking' | 'open_in_app' | 'needs_password' | 'error';

export default function LinkPage() {
  const t = useTranslations('link');
  const router = useRouter();
  const locale = useLocale();
  const searchParams = useSearchParams();
  const { isLoaded, isSignedIn, signOut } = useAuth();
  const { signUp } = useSignUp();
  const { apiFetch } = useApiClient();
  const [phase, setPhase] = useState<Phase>('linking');
  // #1076: the invitation is redeemed in the browser only once the member has
  // declined the offer to open the app (see lib/openInApp.ts).
  const [offerDeclined, setOfferDeclined] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const ranRef = useRef(false);
  const gymId = searchParams.get('gym_id');
  // #4636: a gym with its own app is opened in that app, not the generic one.
  // `undefined` while the gym's scheme is being read; null when it has none.
  const [gymScheme, setGymScheme] = useState<string | null | undefined>(gymId ? undefined : null);
  const appScheme = gymScheme ?? process.env.NEXT_PUBLIC_MOBILE_APP_SCHEME;

  useEffect(() => {
    if (!gymId) return;
    let cancelled = false;
    fetch(`/api/proxy${gymAppPath(gymId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (!cancelled) setGymScheme(typeof body?.mobile_app_scheme === 'string' ? body.mobile_app_scheme : null); })
      .catch(() => { if (!cancelled) setGymScheme(null); });
    return () => { cancelled = true; };
  }, [gymId]);
  // #3859: a Clerk account link staff created — it names its Member, so it is redeemed
  // only by the API, after sign-in, and a refusal stays on screen (no auto-redirect).
  const accountLink = accountLinkToken(searchParams);
  const [linkFailure, setLinkFailure] = useState<AccountLinkFailure | null>(null);

  async function finishLink() {
    if (!gymId) {
      setPhase('error');
      setError(t('error_no_invitation'));
      setTimeout(() => router.replace(`/${locale}`), 2000);
      return;
    }
    try {
      await apiFetch(accountLink ? '/me/link/account-link' : '/me/link', {
        method: 'POST',
        headers: { 'x-gym-id': gymId },
        ...(accountLink ? { body: JSON.stringify({ account_link: accountLink }) } : {}),
      });
      localStorage.setItem(ACTIVE_GYM_KEY, gymId);
      // Full navigation, not router.replace: AppContext loaded /me/gyms and
      // /me/profile before this link existed, and only reloads on mount.
      window.location.replace(`/${locale}`);
    } catch (err: any) {
      setPhase('error');
      if (accountLink) {
        const failure = accountLinkFailure(err.code);
        setLinkFailure(failure);
        setError(t(failure.messageKey));
        return;
      }
      setError(err.message?.includes('404') ? t('error_no_invitation') : t('error_generic'));
      setTimeout(() => router.replace(`/${locale}`), 2000);
    }
  }

  async function finalizeSignUp() {
    const { error: finalizeError } = await signUp.finalize({
      // No-op: we want to call /me/link and navigate ourselves, not let
      // Clerk's default redirect fire first.
      navigate: () => {},
    });
    if (finalizeError) {
      setPhase('error');
      setError(t('error_generic'));
      setTimeout(() => router.replace(`/${locale}/sign-in`), 1500);
      return;
    }
    await finishLink();
  }

  useEffect(() => {
    if (ranRef.current) return;

    const ticket = searchParams.get('__clerk_ticket');

    // #4452: the invitation email links here with Clerk's invitation URL in the
    // fragment (`/link#<url>`), so a tap opens the app; forward it to Clerk,
    // which redirects back to `/link?__clerk_ticket=…`. Only this deployment's
    // own Clerk ticket-accept URL is followed (no open redirect). Clerk need not
    // be loaded for this, and a URL that already carries a ticket is past it.
    if (!ticket) {
      const forward = invitationRedirectUrl(window.location.hash, process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
      if (forward) {
        ranRef.current = true;
        setPhase('linking');
        window.location.replace(forward);
        return;
      }
    }

    if (!isLoaded) return;
    if (gymScheme === undefined) return;

    // The offer comes first because a ticket is single-use: redeeming it here
    // would hand the app a spent invitation. `isNative()` is asked inside the
    // effect — it acts, it does not render.
    if (
      !offerDeclined &&
      openInAppScheme({
        native: isNative(),
        userAgent: navigator.userAgent,
        scheme: appScheme,
        hasTicket: !!ticket,
      })
    ) {
      setPhase('open_in_app');
      return;
    }
    ranRef.current = true;
    setPhase('linking');

    async function start() {
      if (!gymId) {
        setPhase('error');
        setError(t('error_no_invitation'));
        setTimeout(() => router.replace(`/${locale}`), 2000);
        return;
      }

      if (accountLink) {
        if (isSignedIn) {
          await finishLink();
          return;
        }
        setError(t('account_link_signing_in'));
        router.replace(accountLinkSignInPath(locale, window.location.href));
        return;
      }

      if (isSignedIn) {
        if (!ticket) {
          await finishLink();
          return;
        }
        // #759: an invitation ticket belongs to the invitee, never to whoever
        // happens to be signed in (a shared device, a tester's browser) —
        // linking that session instead left the invitation unused. Sign it out
        // and reload the same URL, so the ticket is redeemed below with fresh
        // Clerk state. The callback replaces Clerk's post-sign-out redirect.
        //
        // #1073: the device's push token goes **before** the session does — the
        // delete is authenticated as the member whose device it is, so after
        // `signOut()` there is nothing to call it with, and the alerts of the
        // member signing out would keep arriving on this handset until somebody
        // else signed in on it. A no-op on the web and on a device that never
        // registered one.
        await unregisterPushToken(apiFetch);
        await signOut(() => window.location.replace(window.location.href));
        return;
      }

      if (!ticket) {
        setPhase('error');
        setError(t('error_generic'));
        setTimeout(() => router.replace(`/${locale}/sign-in`), 1500);
        return;
      }

      // Clerk does NOT auto-process an invitation ticket just because it's
      // present in the URL — the app must explicitly redeem it.
      const { error: ticketError } = await signUp.ticket({ ticket });
      if (ticketError) {
        setPhase('error');
        setError(t('error_generic'));
        setTimeout(() => router.replace(`/${locale}/sign-in`), 1500);
        return;
      }

      if (signUp.status === 'complete') {
        await finalizeSignUp();
        return;
      }

      // This instance requires a password to complete sign-up — a ticket
      // alone only verifies the invited email address.
      if (signUp.status === 'missing_requirements' && signUp.missingFields.includes('password')) {
        setPhase('needs_password');
        return;
      }

      setPhase('error');
      setError(t('error_generic'));
      setTimeout(() => router.replace(`/${locale}/sign-in`), 1500);
    }

    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, isSignedIn, offerDeclined, gymScheme]);

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setPasswordError(null);

    if (password.length < 8) {
      setPasswordError(t('password_too_short'));
      return;
    }
    if (password !== confirmPassword) {
      setPasswordError(t('password_mismatch'));
      return;
    }

    setSubmitting(true);
    try {
      // Redeem the ticket again together with the password. Never send
      // emailAddress here: re-sending it replaces the address the ticket
      // verified, leaving the sign-up stuck on an unverified email.
      const { error: passwordSetError } = await signUp.create({
        strategy: 'ticket',
        ticket: searchParams.get('__clerk_ticket') ?? undefined,
        password,
      });
      if (passwordSetError) {
        setPasswordError(passwordSetError.message ?? t('error_generic'));
        setSubmitting(false);
        return;
      }
      if (signUp.status !== 'complete') {
        setPasswordError(t('error_generic'));
        setSubmitting(false);
        return;
      }
      await finalizeSignUp();
    } catch {
      setPasswordError(t('error_generic'));
      setSubmitting(false);
    }
  }

  if (phase === 'open_in_app') {
    const scheme = openInAppScheme({
      native: false,
      userAgent: navigator.userAgent,
      scheme: appScheme,
      hasTicket: true,
    });
    return (
      <div style={{ maxWidth: 360, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 style={{ fontSize: 20, marginBottom: 8 }}>{t('open_in_app_title')}</h1>
        <p style={{ color: memberTheme.textMuted, marginBottom: 24 }}>{t('open_in_app_hint')}</p>
        <a
          href={scheme ? openInAppUrl(scheme, locale, window.location.search) : '#'}
          style={{ ...primaryButtonStyle, display: 'block', padding: 12, marginBottom: 12, textDecoration: 'none' }}
        >
          {t('open_in_app_button')}
        </a>
        <button
          type="button"
          onClick={() => setOfferDeclined(true)}
          style={{ ...secondaryButtonStyle, width: '100%', padding: 12 }}
        >
          {t('continue_in_browser')}
        </button>
      </div>
    );
  }

  if (phase === 'needs_password') {
    return (
      <div style={{ maxWidth: 360, margin: '60px auto', padding: '0 20px' }}>
        <h1 style={{ fontSize: 20, marginBottom: 8 }}>{t('set_password_title')}</h1>
        <p style={{ color: memberTheme.textMuted, marginBottom: 24 }}>{t('set_password_hint')}</p>
        <form onSubmit={handlePasswordSubmit}>
          <label style={{ display: 'block', marginBottom: 4 }}>{t('password_label')}</label>
          <PasswordInput
            value={password}
            onChange={setPassword}
            showLabel={t('show_password')}
            hideLabel={t('hide_password')}
          />
          <label style={{ display: 'block', marginBottom: 4 }}>{t('confirm_password_label')}</label>
          <PasswordInput
            value={confirmPassword}
            onChange={setConfirmPassword}
            showLabel={t('show_password')}
            hideLabel={t('hide_password')}
          />
          {passwordError && <p style={{ color: memberTheme.statusError, marginBottom: 16 }}>{passwordError}</p>}
          <button type="submit" disabled={submitting} style={{ ...primaryButtonStyle, width: '100%', padding: 12, fontSize: 15, fontWeight: 600 }}>
            {submitting ? t('submitting') : t('submit')}
          </button>
        </form>
        <div id="clerk-captcha" />
      </div>
    );
  }

  // #3859: a refused account link says why and offers what could change the answer.
  async function signInWithAnotherAccount() {
    await unregisterPushToken(apiFetch);
    await signOut(() => window.location.replace(window.location.href));
  }

  return (
    <div style={{ textAlign: 'center', padding: '60px 20px' }}>
      <p>{error ?? t('linking')}</p>
      {linkFailure && (
        <div style={{ maxWidth: 360, margin: '16px auto 0', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {linkFailure.offerAnotherAccount && (
            <button type="button" onClick={signInWithAnotherAccount} style={{ ...primaryButtonStyle, width: '100%', padding: 12 }}>
              {t('account_link_use_another_account')}
            </button>
          )}
          {linkFailure.offerRetry && (
            <button
              type="button"
              onClick={() => { setLinkFailure(null); setError(null); setPhase('linking'); void finishLink(); }}
              style={{ ...secondaryButtonStyle, width: '100%', padding: 12 }}
            >
              {t('account_link_retry')}
            </button>
          )}
        </div>
      )}
      {/* Required mount point for Clerk's bot-protection CAPTCHA — sign-up
          (including ticket-based) fails with a captcha_invalid error without it. */}
      <div id="clerk-captcha" />
    </div>
  );
}

// A password field with an eye button that toggles the characters visible.
function PasswordInput({ value, onChange, showLabel, hideLabel }: {
  value: string;
  onChange: (value: string) => void;
  showLabel: string;
  hideLabel: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div style={{ position: 'relative', marginBottom: 16 }}>
      <input
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="new-password"
        style={{ width: '100%', padding: '10px 44px 10px 10px', boxSizing: 'border-box' }}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? hideLabel : showLabel}
        aria-pressed={visible}
        title={visible ? hideLabel : showLabel}
        style={{
          position: 'absolute', top: 0, right: 0, bottom: 0, width: 40,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: memberTheme.textMuted,
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </div>
  );
}
