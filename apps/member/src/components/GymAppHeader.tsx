'use client';

import type { MobileAppBranding } from '@/lib/mobileApp';
import { brandingLogo, brandingShowsName } from '@/lib/mobileApp';
import { memberTheme } from '@/lib/memberChrome';

/**
 * #4636, #4631 — the gym's logo and name on the screens its own app shows before
 * anyone has signed in: the welcome screen and the sign-in screen.
 */
export function GymAppHeader({ branding, subtitle }: { branding: MobileAppBranding; subtitle: string }) {
  const logo = brandingLogo(branding);
  return (
    <header style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center' }}>
      {logo && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt={branding.gymName} style={{ maxWidth: 220, maxHeight: 96, objectFit: 'contain' }} />
      )}
      {brandingShowsName(branding) && (
        <h1 style={{ margin: 0, fontSize: 22, color: memberTheme.title1, fontFamily: memberTheme.title1Font }}>
          {branding.gymName}
        </h1>
      )}
      <p style={{ margin: 0, fontSize: 15, color: memberTheme.textMuted }}>{subtitle}</p>
    </header>
  );
}
