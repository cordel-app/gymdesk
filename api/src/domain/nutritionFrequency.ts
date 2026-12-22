/**
 * #4699 — how many days a week something in a Nutrition Plan applies. One vocabulary for the
 * frequency each Nutrition Goal holds (`*_goals.frequency`) and the single frequency a plan's
 * Dietary Restrictions share (`restrictions_frequency` on the template / the assigned plan).
 *
 * The value names a number of days, never which days. It informs the member; it does not change
 * what My Nutrition counts (`nutritionProgress.ts`), where both still apply every day.
 *
 * The list is also in the CHECK constraints of migration 591 and mirrored by
 * `apps/admin/src/lib/nutritionFrequency.ts` (`nutrition-frequency.unit.test.ts` compares them).
 */
export const NUTRITION_FREQUENCIES = [
  'daily', '6_per_week', '5_per_week', '4_per_week', '3_per_week', '2_per_week', '1_per_week',
] as const;
export type NutritionFrequency = (typeof NUTRITION_FREQUENCIES)[number];

export const DEFAULT_NUTRITION_FREQUENCY: NutritionFrequency = 'daily';

function isNutritionFrequency(value: unknown): value is NutritionFrequency {
  return (NUTRITION_FREQUENCIES as readonly unknown[]).includes(value);
}

/** A request's value: absent, `null` and blank mean "every day"; anything else must be in the list. */
export function parseNutritionFrequency(input: unknown): { value: NutritionFrequency } | { error: string } {
  if (input === undefined || input === null) return { value: DEFAULT_NUTRITION_FREQUENCY };
  const value = typeof input === 'string' ? input.trim() : input;
  if (value === '') return { value: DEFAULT_NUTRITION_FREQUENCY };
  if (isNutritionFrequency(value)) return { value };
  return { error: `frequency must be one of: ${NUTRITION_FREQUENCIES.join(', ')}` };
}

/**
 * A value stored before migration 591, by the migration's own rule: `weekly` was once a week,
 * anything unknown is the column's old default. An edit checkpoint keeps the content as JSON,
 * which the migration does not rewrite, so a restore reads through this.
 */
export function storedNutritionFrequency(value: unknown): NutritionFrequency {
  if (isNutritionFrequency(value)) return value;
  return typeof value === 'string' && value.trim().toLowerCase() === 'weekly' ? '1_per_week' : DEFAULT_NUTRITION_FREQUENCY;
}
