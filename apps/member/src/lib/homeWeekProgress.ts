// #4762 — which weekly progress donuts Home shows, and what each reads. Pure: no React, no
// `t()`, no network. It counts nothing: the percentage is the `week` figure of the same
// `/me/training-progress` and `/me/nutrition-progress` answers behind each section's *This
// Week* card, and whether a plan is in force this week is their `plan_in_week`.
import { MY_TRAINING_TAB_FLAGS } from './memberWebTabs';
import { indicatorPercent } from './nutritionDayIndicator';
import type { ProgressCounts } from './trainingWeek';

export interface SectionWeekProgress { week: ProgressCounts; plan_in_week?: boolean }
export type WeekDonutSection = 'training' | 'nutrition';
export interface WeekDonut {
  section: WeekDonutSection;
  percent: number;
  /** The section's own name, as its Home tile spells it. */
  labelKey: string;
  /** The section's page, without the locale. */
  path: string;
}

/** Every flag (ancestors included) that must be on for the section to show this figure itself. */
const SECTIONS: Record<WeekDonutSection, { flags: string[]; labelKey: string; path: string }> = {
  training: { flags: ['training.training_plans', MY_TRAINING_TAB_FLAGS.plan], labelKey: 'nav.training', path: '/training' },
  nutrition: { flags: ['nutrition.nutrition_plans', 'member_web.my_nutrition'], labelKey: 'nav.nutrition', path: '/nutrition' },
};

/** Training then Nutrition; a section with no plan in force this week, or not offered, has none. */
export function homeWeekDonuts(
  progress: Record<WeekDonutSection, SectionWeekProgress | null>,
  flagOn: (featureKey: string) => boolean,
): WeekDonut[] {
  return (Object.keys(SECTIONS) as WeekDonutSection[]).flatMap((section) => {
    const answer = progress[section];
    const { flags, labelKey, path } = SECTIONS[section];
    if (!answer?.plan_in_week || !flags.every(flagOn)) return [];
    return [{ section, percent: indicatorPercent(answer.week.percent) ?? 0, labelKey, path }];
  });
}
