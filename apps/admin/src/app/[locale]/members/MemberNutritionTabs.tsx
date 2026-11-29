'use client';

// #3574 — the Nutrition tab's two sub-tabs, Nutrition Plan | Progress. The plan's
// sections are the card's own (`plan`), unchanged; Progress is the read-only
// dashboard. A strip of its own, so the Member card still draws no tab strip
// (#961: the Member strip is the page's).

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Tabs } from '@/components/Tabs';
import { DEFAULT_NUTRITION_SUBTAB, NUTRITION_SUBTABS, type NutritionSubtabId } from './memberTabs';
import { MemberNutritionProgress } from './MemberComplianceProgress';

export function MemberNutritionTabs({ memberId, plan }: { memberId: number | string; plan: React.ReactNode }) {
  const t = useTranslations('members');
  const [active, setActive] = useState<NutritionSubtabId>(DEFAULT_NUTRITION_SUBTAB);
  return (
    <>
      <Tabs tabs={NUTRITION_SUBTABS} active={active} onChange={setActive} label={(key) => t(key)} ariaLabel={t('nutrition_subtabs_label')} />
      {active === 'plan' ? plan : <MemberNutritionProgress memberId={memberId} />}
    </>
  );
}
