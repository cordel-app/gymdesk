/**
 * #4564 — what the Members App's expanded purchase states besides its items: who the purchase is
 * for and how it is paid. Pure: the loader (`loadMemberPurchases()`) hands it the purchase's own
 * plans, Products and Billing Events; nothing here reads a Member's current payment method.
 *
 *   - **Beneficiaries**: every Member a line of the purchase is for — a plan's beneficiaries, a plan
 *     line's assignee, a Product's beneficiary — each once, in the order the items list them.
 *   - **Payment method**: the method of the purchase's own payment, read from its Billing Events in
 *     creation order (the checkout's event first): the first one whose payment attempt names a
 *     method (`purchasePayment()` already picks, per event, the successful attempt over a failed
 *     one). Null while nothing has been attempted — never the Member's default method.
 */

export interface SummaryMember { id: number; name: string | null }

export interface SummaryPlan {
  beneficiaries: readonly SummaryMember[];
  products: ReadonlyArray<{ beneficiary: SummaryMember | null }>;
}

/** The purchase's beneficiaries, each Member once, in item order. */
export function purchaseBeneficiaries(
  plans: readonly SummaryPlan[],
  products: ReadonlyArray<{ beneficiary: SummaryMember | null }>,
): SummaryMember[] {
  const out: SummaryMember[] = [];
  const seen = new Set<number>();
  const add = (m: SummaryMember | null | undefined) => {
    if (!m || seen.has(m.id)) return;
    seen.add(m.id);
    out.push({ id: m.id, name: m.name });
  };
  for (const plan of plans) {
    plan.beneficiaries.forEach(add);
    plan.products.forEach((l) => add(l.beneficiary));
  }
  products.forEach((l) => add(l.beneficiary));
  return out;
}

/** The method the purchase is paid with: the first of its events (by id) whose attempt names one. */
export function purchasePaymentMethodName(
  events: ReadonlyArray<{ id: number; payment_method_name: string | null }>,
): string | null {
  const ordered = [...events].sort((a, b) => a.id - b.id);
  return ordered.find((e) => e.payment_method_name)?.payment_method_name ?? null;
}
