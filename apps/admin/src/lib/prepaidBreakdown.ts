// #3960 stage 2 — how a Membership Fee line explains the Promotion Pay Beforehand lump it
// collects: `1 free Plan period + 2 prepaid periods at Promotion price (€10.00) + 1 prepaid
// period at regular price (€100.00)`.
//
// The groups are the server's (`prepaid_breakdown`, from the engine's own per-period resolution);
// this module only words them, in the one `billing_frequency` namespace the prepayment labels
// already live in, so the Initial Payment and the Billing Event Simulation say the same sentence.
// It computes nothing: no count, no price and no total is derived here.
//
// Pure — no React; the key is decided before the translator is called.

export interface PrepaidBreakdownGroup {
  source: 'promotion' | 'regular' | 'plan_waiver';
  periods: number;
  amount: number;
}

const KEYS: Record<PrepaidBreakdownGroup['source'], string> = {
  plan_waiver: 'breakdown_plan_waiver',
  promotion: 'breakdown_promotion',
  regular: 'breakdown_regular',
};

/** The locale key (`billing_frequency.<key>`) of one group, or `null` for a source this app does not know. */
export function prepaidBreakdownKey(group: Pick<PrepaidBreakdownGroup, 'source'>): string | null {
  return KEYS[group.source] ?? null;
}

/** The explanation of a line's prepaid periods, or `null` when the line has none to explain. */
export function prepaidBreakdownLabel(
  groups: readonly PrepaidBreakdownGroup[] | null | undefined,
  tFreq: (key: string, values?: Record<string, string | number>) => string,
  money: (amount: number) => string,
): string | null {
  if (!groups || groups.length === 0) return null;
  const parts: string[] = [];
  for (const group of groups) {
    const key = prepaidBreakdownKey(group);
    if (!key || !(group.periods > 0)) continue;
    parts.push(tFreq(key, { count: group.periods, amount: money(group.amount) }));
  }
  return parts.length > 0 ? parts.join(' + ') : null;
}
