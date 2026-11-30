'use client';

import { SignOutButton } from '@clerk/nextjs';
import { useTranslations } from 'next-intl';
import { DEFAULT_GYM_FORMAT, formatGymDateTime } from '@/lib/gymFormat';
import { maintenanceFormatSettings, type GymMaintenanceInfo } from '@/lib/gymMaintenance';
import { secondaryBtnStyle } from './formChrome';
import { cardSurfaceStyle } from './ui';

/**
 * #3614 — what the Admin App shows instead of any screen while the active gym is
 * in Maintenance. The API is what refuses the requests (`503 gym_maintenance`);
 * this replaces the whole interface with a plain message naming the expected end
 * in the gym's own date and time settings, and offers only signing out.
 */
export function GymMaintenanceScreen({
  info,
  gym,
}: {
  info: GymMaintenanceInfo;
  gym: { time_zone?: string | null; date_format?: string | null; time_format?: string | null } | null;
}) {
  const t = useTranslations('gym_maintenance');
  const until = info.until ? formatGymDateTime(info.until, maintenanceFormatSettings(DEFAULT_GYM_FORMAT, gym)) : null;
  return (
    <main style={{ display: 'flex', justifyContent: 'center', padding: '64px 16px' }}>
      <section
        role="alert"
        style={{ ...cardSurfaceStyle, maxWidth: 460, width: '100%', padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center' }}
      >
        <h1 style={{ margin: 0, fontSize: 20 }}>{t('title')}</h1>
        {info.gymName && <p style={{ margin: 0, fontWeight: 600 }}>{info.gymName}</p>}
        <p style={{ margin: 0, fontSize: 15 }}>
          {until ? t('message', { until }) : t('message_no_end')}
        </p>
        <SignOutButton>
          <button type="button" style={secondaryBtnStyle}>{t('sign_out')}</button>
        </SignOutButton>
      </section>
    </main>
  );
}
