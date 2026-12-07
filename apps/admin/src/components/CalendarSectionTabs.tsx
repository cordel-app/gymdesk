'use client';

import { gymRoles } from '@/config/permissions';
import React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Tabs, type TabDescriptor } from '@/components/Tabs';
import { useGym } from '@/context/GymContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { navigationGroups, visibleNavTabs, type NavTab } from '@/config/navigationGroups';

/**
 * #1749: the Calendar section's tab strip — Calendar | Activities | Operating
 * Hours (#1770: the sidebar's Calendar entry is a direct link, so Operating
 * Hours is reached from here). Each tab is its own route, so every existing URL
 * keeps working; the strip is the app's one `Tabs` component.
 *
 * #3731: the tabs are the Calendar item's declared `tabs`
 * (`config/navigationGroups.ts`), each behind its own child flag of the
 * Calendar section (`calendar.calendar`, `calendar.activities`,
 * `calendar.operating_hours`), and `visibleNavTabs()` decides which are shown —
 * the same rule the sidebar uses, so Activities still needs the ORGANIZATION
 * module. A tab hidden here is also refused at its route (`FeatureRouteGuard`).
 */
export type CalendarSectionTab = 'calendar' | 'activities' | 'operating_hours';

export const CALENDAR_SECTION_TABS: NavTab[] =
  navigationGroups.find((g) => g.id === 'calendar')?.items[0]?.tabs ?? [];

export function calendarTabFeatureKey(tab: CalendarSectionTab): string {
  return CALENDAR_SECTION_TABS.find((t) => t.id === tab)!.featureKey;
}

export function CalendarSectionTabs({ active }: { active: CalendarSectionTab }) {
  const t = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const { flags } = useFeatureFlags();
  const { isSuperadmin, activeGym } = useGym();
  const { isImpersonating } = useImpersonation();
  const userRole = (isSuperadmin && !isImpersonating) ? 'superadmin' : (activeGym ? gymRoles(activeGym) : 'member');

  const visible = visibleNavTabs(CALENDAR_SECTION_TABS, userRole, flags);
  if (visible.length < 2) return null;
  const tabs: TabDescriptor<CalendarSectionTab>[] = visible.map((tab) => ({
    id: tab.id as CalendarSectionTab,
    labelKey: tab.labelKey.replace(/^nav\./, ''),
  }));

  return (
    <Tabs
      tabs={tabs}
      active={active}
      ariaLabel={t('calendar_tabs')}
      label={(key) => t(key)}
      onChange={(tab) => {
        if (tab === active) return;
        const target = visible.find((v) => v.id === tab);
        if (target) router.push(target.href.replace('{{locale}}', locale));
      }}
    />
  );
}
