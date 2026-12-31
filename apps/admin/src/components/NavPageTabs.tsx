'use client';

import React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { gymRoles } from '@/config/permissions';
import { Tabs } from '@/components/Tabs';
import { useGym } from '@/context/GymContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { navigationGroups, visibleNavTabs } from '@/config/navigationGroups';

/**
 * #4840 — the tab strip of a page whose tabs are declared on its navigation item, each its own
 * route: Members and Staff (the list, and who is assigned to whom) and Expenses (#4833: the
 * expenses, and the recurring ones). A strip with fewer than two visible tabs is not drawn: the
 * assignment tabs exist only while the gym limits its trainers and nutritionists to their own
 * Members, so with *All Members* those pages have none.
 */
const PAGES = { members: '/{{locale}}/members', staff: '/{{locale}}/staff', expenses: '/{{locale}}/finance/expenses' } as const;
export type NavTabsPage = keyof typeof PAGES;

export function navPageTabs(page: NavTabsPage) {
  return navigationGroups.flatMap((g) => g.items).find((item) => item.href === PAGES[page])?.tabs ?? [];
}

/** The page's tabs this user sees now. */
export function useNavPageTabs(page: NavTabsPage) {
  const { flags } = useFeatureFlags();
  const { isSuperadmin, activeGym } = useGym();
  const { isImpersonating } = useImpersonation();
  const role = isSuperadmin && !isImpersonating ? 'superadmin' : (activeGym ? gymRoles(activeGym) : 'member');
  return visibleNavTabs(navPageTabs(page), role, flags, {
    membersLimited: activeGym?.staff_member_access === 'assigned',
  });
}

export function NavPageTabs({ page, active, guard = (go) => go() }: {
  page: NavTabsPage;
  active: string;
  /** Runs before leaving the page, for a page that may hold an unsaved form. */
  guard?: (go: () => void) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const tabs = useNavPageTabs(page);
  if (tabs.length < 2) return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <Tabs
        tabs={tabs}
        active={active}
        ariaLabel={t(`nav.${page}`)}
        label={(key) => t(key as any)}
        onChange={(id) => {
          const target = tabs.find((tab) => tab.id === id);
          if (target && id !== active) guard(() => router.push(target.href.replace('{{locale}}', locale)));
        }}
      />
    </div>
  );
}
