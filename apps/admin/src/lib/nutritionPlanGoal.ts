/**
 * #4698: the text beside a Nutrition Plan goal's name in the plan tree. Quantity and unit are
 * optional independently, so only the parts the goal has are written ("1.00 g · daily",
 * "3 · daily", "daily").
 */
export function planGoalDetail(goal: {
  quantity: number | string | null; unit: string | null; frequency: string | null;
}): string {
  const amount = [goal.quantity, goal.unit].filter((v) => v != null && v !== '').join(' ');
  return [amount, goal.frequency].filter(Boolean).join(' · ');
}
