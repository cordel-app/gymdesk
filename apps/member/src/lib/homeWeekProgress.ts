// #4762 — which progress donuts Home shows, and what each reads. Pure: no React, no
// `t()`, no network. It counts nothing: the percentage is the `week` figure of the same
// `/me/training-progress` and `/me/nutrition-progress` answers behind each section's *This
// Week* card, and whether a plan is in force this week is their `plan_in_week`. My Goals
// (#4810) is the one figure that is not weekly: `overall_progress` of `/me/personal-goals`.
import { MY_TRAINING_TAB_FLAGS } from './memberWebTabs';
import { indicatorPercent } from './nutritionDayIndicator';
import type { ProgressCounts } from './trainingWeek';

export interface SectionWeekProgress { week: ProgressCounts; plan_in_week?: boolean }
export interface GoalsOverallProgress { overall_progress?: number | null }
export type WeekDonutSection = 'training' | 'nutrition';
export interface HomeDonut {
  section: WeekDonutSection | 'goals';
  percent: number;
  /** Whether the figure is this week's; the donut says so under its title. */
  weekly: boolean;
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

/** The flags `GET /me/personal-goals` and its page are behind. */
const GOALS_FLAGS = ['nutrition.personal_goals', 'member_web.my_goals'];

/**
 * Training, Nutrition, then Goals. A section with no plan in force this week, or not offered, has
 * none; neither does Goals when no goal the member pursues has a progress figure (`null`).
 */
export function homeDonuts(
  progress: Record<WeekDonutSection, SectionWeekProgress | null> & { goals: GoalsOverallProgress | null },
  flagOn: (featureKey: string) => boolean,
): HomeDonut[] {
  const weekly = (Object.keys(SECTIONS) as WeekDonutSection[]).flatMap((section): HomeDonut[] => {
    const answer = progress[section];
    const { flags, labelKey, path } = SECTIONS[section];
    if (!answer?.plan_in_week || !flags.every(flagOn)) return [];
    return [{ section, percent: indicatorPercent(answer.week.percent) ?? 0, weekly: true, labelKey, path }];
  });
  const goals = indicatorPercent(progress.goals?.overall_progress);
  if (goals === null || !GOALS_FLAGS.every(flagOn)) return weekly;
  return [...weekly, { section: 'goals', percent: goals, weekly: false, labelKey: 'nav.goals', path: '/goals' }];
}
