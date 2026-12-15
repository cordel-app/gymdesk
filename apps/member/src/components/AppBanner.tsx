'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { memberTheme, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';
import { isNative } from '@/lib/native';
import { MEMBER_LOCALES } from '@/lib/memberLocale';
import { APP_BANNER_DISMISSED_KEY, appBanner, type AppBanner as Banner } from '@/lib/appBanner';

/**
 * #4452 — the Members website's *Open in the app / Get it on Google Play* strip
 * on an Android browser. What it shows, and whether at all, is
 * `lib/appBanner.ts`'; this component reads the browser and draws. It resolves
 * after mount (never during render: the server cannot know the device), so the
 * first paint never carries it.
 */
export function AppBanner() {
  const t = useTranslations('app_banner');
  const pathname = usePathname();
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function resolve() {
      let dismissedAt: string | null = null;
      try {
        dismissedAt = window.localStorage.getItem(APP_BANNER_DISMISSED_KEY);
      } catch {
        dismissedAt = null;
      }
      let installed: boolean | null = null;
      const nav = navigator as Navigator & { getInstalledRelatedApps?: () => Promise<unknown[]> };
      if (typeof nav.getInstalledRelatedApps === 'function') {
        try {
          installed = (await nav.getInstalledRelatedApps()).length > 0;
        } catch {
          installed = null;
        }
      }
      if (cancelled) return;
      setBanner(
        appBanner({
          native: isNative(),
          userAgent: navigator.userAgent,
          pathname: window.location.pathname,
          search: window.location.search,
          locales: MEMBER_LOCALES,
          dismissedAt,
          now: Date.now(),
          scheme: process.env.NEXT_PUBLIC_MOBILE_APP_SCHEME,
          playStoreUrl: process.env.NEXT_PUBLIC_MOBILE_PLAY_STORE_URL,
          installed,
        }),
      );
    }
    resolve();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  if (!banner) return null;

  function dismiss() {
    try {
      window.localStorage.setItem(APP_BANNER_DISMISSED_KEY, String(Date.now()));
    } catch {
      // Private mode: the strip goes for this page view only.
    }
    setBanner(null);
  }

  return (
    <div
      role="region"
      aria-label={t('label')}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
        padding: '8px 12px',
        background: memberTheme.surface,
        color: memberTheme.text,
        borderBottom: `1px solid ${memberTheme.separator}`,
        fontSize: 14,
      }}
    >
      <span style={{ flex: '1 1 140px' }}>{t('text')}</span>
      {banner.openUrl && (
        <a href={banner.openUrl} style={{ ...primaryButtonStyle, textDecoration: 'none', padding: '6px 12px', fontSize: 14 }}>
          {t('open')}
        </a>
      )}
      {banner.getUrl && (
        <a
          href={banner.getUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ ...secondaryButtonStyle, textDecoration: 'none', padding: '6px 12px', fontSize: 14 }}
        >
          {t('get')}
        </a>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('dismiss')}
        style={{ background: 'none', border: 'none', color: memberTheme.textMuted, fontSize: 18, cursor: 'pointer', padding: 4 }}
      >
        ✕
      </button>
    </div>
  );
}
