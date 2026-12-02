'use client';

import { useGym } from '@/context/GymContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { visibleFlaggedTabs } from '@/lib/featureFlagAccess';

/**
 * #3731 stage 3 — the in-page tabs of a page whose tabs are child feature flags
 * (the Nutrition Library, Tax & Compliance): the visible ones, in strip order,
 * and whether the flags are still loading (a page renders no tab while they
 * are, so a disabled one never flashes or requests its data). A superadmin
 * acting as themselves sees every tab, as on the sidebar; while impersonating,
 * the impersonated user's flags decide (#439).
 */
export function useFlaggedTabs<T extends { featureKey: string }>(tabs: readonly T[]): { visible: T[]; loading: boolean } {
  const { isSuperadmin } = useGym();
  const { isImpersonating } = useImpersonation();
  const { flags, loading } = useFeatureFlags();
  const allFlagsOn = isSuperadmin && !isImpersonating;
  return { visible: visibleFlaggedTabs(tabs, flags, allFlagsOn), loading: allFlagsOn ? false : loading };
}
