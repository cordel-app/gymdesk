'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useGym } from '@/context/GymContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { isFeatureFlagOn } from '@/lib/featureFlagAccess';
import { cardMutedTextStyle } from '@/components/formChrome';

/**
 * #3731 — a page reached by its URL renders only while its feature flag (and
 * every ancestor) is on. The page under it is not mounted otherwise, so it
 * requests nothing; the API refuses its routes independently
 * (`requireFeatureEnabled`). Nothing is rendered while the flags load, so a
 * disabled page never flashes.
 *
 * A superadmin acting as themselves sees every page, as they see every sidebar
 * entry; while impersonating, the impersonated user's flags decide (#439).
 */
export function FeatureRouteGuard({ featureKey, children }: { featureKey: string; children: React.ReactNode }) {
  const t = useTranslations('common');
  const { isSuperadmin } = useGym();
  const { isImpersonating } = useImpersonation();
  const { flags, loading } = useFeatureFlags();

  if (isSuperadmin && !isImpersonating) return <>{children}</>;
  if (loading) return null;
  if (!isFeatureFlagOn(flags, featureKey)) {
    return (
      <div role="status" style={{ ...cardMutedTextStyle, padding: 24 }}>
        {t('feature_disabled')}
      </div>
    );
  }
  return <>{children}</>;
}
