/**
 * #4699: how many days a week a Nutrition Goal, or a plan's Dietary Restrictions as a whole,
 * applies. Mirror of `api/src/domain/nutritionFrequency.ts`, in the order the selectors list it.
 */
export const NUTRITION_FREQUENCIES = [
  'daily', '6_per_week', '5_per_week', '4_per_week', '3_per_week', '2_per_week', '1_per_week',
] as const;

export const DEFAULT_NUTRITION_FREQUENCY = 'daily';

/** "Every day", "3 days a week"… A value outside the list is shown as it is: `t()` has no fallback. */
export function nutritionFrequencyLabel(t: (key: string) => string, frequency: string): string {
  return (NUTRITION_FREQUENCIES as readonly string[]).includes(frequency)
    ? t(`nutrition_plan_templates.tree_frequency_${frequency}`)
    : frequency;
}
