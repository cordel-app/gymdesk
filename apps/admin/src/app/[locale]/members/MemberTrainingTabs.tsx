'use client';

// #3575 — the Training Plan tab's two sub-tabs, Training Plan | Progress, #3574's
// Nutrition shape over workouts. The plan's section is the card's own (`plan`),
// unchanged; Progress is the read-only workout-compliance dashboard.

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Tabs } from '@/components/Tabs';
import { DEFAULT_TRAINING_SUBTAB, TRAINING_SUBTABS, type TrainingSubtabId } from './memberTabs';
import { MemberTrainingProgress } from './MemberComplianceProgress';

export function MemberTrainingTabs({ memberId, plan }: { memberId: number | string; plan: React.ReactNode }) {
  const t = useTranslations('members');
  const [active, setActive] = useState<TrainingSubtabId>(DEFAULT_TRAINING_SUBTAB);
  return (
    <>
      <Tabs tabs={TRAINING_SUBTABS} active={active} onChange={setActive} label={(key) => t(key)} ariaLabel={t('training_subtabs_label')} />
      {active === 'plan' ? plan : <MemberTrainingProgress memberId={memberId} />}
    </>
  );
}
