'use client';

import { SignOutButton } from '@clerk/nextjs';
import { useTranslations } from 'next-intl';
import { secondaryBtnStyle } from './formChrome';
import { cardSurfaceStyle } from './ui';

/**
 * #4108 — what the Admin app shows instead of any screen to a signed-in person
 * who works in no gym (a Members App login, or staff not added to a gym yet).
 * The API already refuses their reads; this says so and offers only signing out.
 */
export function NoAdminAccessScreen() {
  const t = useTranslations('no_admin_access');
  return (
    <main style={{ display: 'flex', justifyContent: 'center', padding: '64px 16px' }}>
      <section
        role="alert"
        style={{ ...cardSurfaceStyle, maxWidth: 460, width: '100%', padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center' }}
      >
        <h1 style={{ margin: 0, fontSize: 20 }}>{t('title')}</h1>
        <p style={{ margin: 0, fontSize: 15 }}>{t('message')}</p>
        <SignOutButton>
          <button type="button" style={secondaryBtnStyle}>{t('sign_out')}</button>
        </SignOutButton>
      </section>
    </main>
  );
}
