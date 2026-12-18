'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useAuth } from '@clerk/nextjs';
import { usePathname } from 'next/navigation';
import { isNotAppMember } from '@/lib/mobileApp';
import { useApp } from '@/context/AppContext';
import { accessRevokedMessageKey } from '@/lib/memberAccessRevoked';
import { DEFAULT_GYM_FORMAT, formatGymDateTime } from '@/lib/gymFormat';
import { maintenanceFormatSettings } from '@/lib/gymMaintenance';
import { memberTheme, primaryButtonStyle, sectionCardStyle } from '@/lib/memberChrome';
import { LogoutConfirmDialog } from './LogoutConfirmDialog';
import { ProfileCompletionGate } from './ProfileCompletionGate';

/**
 * #2681 — what a member whose Access Rights are `revoked` sees instead of any
 * page. The API is what refuses them (every request answers `403
 * member_access_revoked`); this only replaces the page with the explanation,
 * worded in the member's profile language (`MemberLocalePreference` moves the
 * route onto it first) and naming their gym. Log out is the app's one logout
 * (#1282), which while impersonating leaves the member and keeps the
 * superadmin signed in.
 */
export function MemberAccessGate({ children }: { children: ReactNode }) {
  const { accessRevoked, gymMaintenance, appBranding, loading, gyms } = useApp();
  const { isSignedIn } = useAuth();
  const pathname = usePathname() ?? '';
  const t = useTranslations();
  const [confirmLogout, setConfirmLogout] = useState(false);

  // #3614: a gym in Maintenance replaces every page with a plain message naming
  // the expected end, in the gym's own date and time settings.
  if (gymMaintenance) {
    const until = gymMaintenance.until
      ? formatGymDateTime(gymMaintenance.until, maintenanceFormatSettings(DEFAULT_GYM_FORMAT, gymMaintenance))
      : null;
    return (
      <main style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
        <section role="alert" style={{ ...sectionCardStyle, maxWidth: 420, width: '100%', padding: 24, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center' }}>
          <h1 style={{ margin: 0, fontSize: 20, color: memberTheme.title1, fontFamily: memberTheme.title1Font }}>
            {t('gym_maintenance.title')}
          </h1>
          {gymMaintenance.gymName && (
            <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: memberTheme.text }}>{gymMaintenance.gymName}</p>
          )}
          <p style={{ margin: 0, fontSize: 15, color: memberTheme.text }}>
            {until ? t('gym_maintenance.message', { until }) : t('gym_maintenance.message_no_end')}
          </p>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            style={{ ...primaryButtonStyle, padding: '12px 24px', fontSize: 15, fontWeight: 600 }}
          >
            {t('nav.logout')}
          </button>
        </section>
        {confirmLogout && <LogoutConfirmDialog onClose={() => setConfirmLogout(false)} />}
      </main>
    );
  }

  // #4636: a gym's own app is that gym's members' app. Someone signed in who is
  // not a member of it (the API lists them no gym) is told so, not shown an empty app.
  if (isNotAppMember({ branding: appBranding, signedIn: !!isSignedIn, loading, gymCount: gyms.length, pathname })) {
    return (
      <main style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
        <section role="alert" style={{ ...sectionCardStyle, maxWidth: 420, width: '100%', padding: 24, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center' }}>
          <h1 style={{ margin: 0, fontSize: 20, color: memberTheme.title1, fontFamily: memberTheme.title1Font }}>
            {t('app_lock.title')}
          </h1>
          <p style={{ margin: 0, fontSize: 15, color: memberTheme.text }}>
            {t('app_lock.message', { gymName: appBranding!.gymName })}
          </p>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            style={{ ...primaryButtonStyle, padding: '12px 24px', fontSize: 15, fontWeight: 600 }}
          >
            {t('nav.logout')}
          </button>
        </section>
        {confirmLogout && <LogoutConfirmDialog onClose={() => setConfirmLogout(false)} />}
      </main>
    );
  }

  // #4451 stage 4: a Member with a required profile field still empty completes it first.
  if (!accessRevoked) return <ProfileCompletionGate>{children}</ProfileCompletionGate>;

  const key = accessRevokedMessageKey(accessRevoked);
  return (
    <main style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
      <section role="alert" style={{ ...sectionCardStyle, maxWidth: 420, width: '100%', padding: 24, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center' }}>
        <h1 style={{ margin: 0, fontSize: 20, color: memberTheme.title1, fontFamily: memberTheme.title1Font }}>
          {t('access_revoked.title')}
        </h1>
        <p style={{ margin: 0, fontSize: 15, color: memberTheme.text }}>
          {key === 'message'
            ? t('access_revoked.message', { gymName: accessRevoked.gymName ?? '' })
            : t('access_revoked.message_no_gym')}
        </p>
        <button
          type="button"
          onClick={() => setConfirmLogout(true)}
          style={{ ...primaryButtonStyle, padding: '12px 24px', fontSize: 15, fontWeight: 600 }}
        >
          {t('nav.logout')}
        </button>
      </section>
      {confirmLogout && <LogoutConfirmDialog onClose={() => setConfirmLogout(false)} />}
    </main>
  );
}
