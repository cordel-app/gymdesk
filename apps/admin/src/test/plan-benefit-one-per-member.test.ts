import { describe, expect, it } from 'vitest';
import { ProductBenefitRow, ProductOption, isOnePerMemberBenefitRow, updateBenefitRow } from '@/lib/benefitEditing';

// #3629 stage 1 — choosing a One per Member Product on a Plan line makes it one per member.
const options: ProductOption[] = [
  { id: 1, name: 'Locker', type: 'service', billing_frequency: 'month', status: 'active', benefit_category: 'periodical' },
  { id: 2, name: 'Towel', type: 'service', billing_frequency: 'month', status: 'active', benefit_category: 'periodical', one_per_member: true },
];

function apply(draft: ProductBenefitRow[], patch: Partial<ProductBenefitRow>): ProductBenefitRow[] {
  let next = draft;
  updateBenefitRow((fn) => { next = fn(next); }, options, 0, patch);
  return next;
}

describe('One per Member plan lines', () => {
  const row: ProductBenefitRow = {
    product_id: 1, quantity: 3, product_name: 'Locker', product_type: 'service',
    product_billing_frequency: 'month', product_status: 'active',
  };

  it('resets the quantity to 1 when the line switches to a One per Member Product', () => {
    const [next] = apply([row], { product_id: 2 });
    expect(isOnePerMemberBenefitRow(next)).toBe(true);
    expect(next.quantity).toBe(1);
  });

  it('keeps the quantity of an ordinary Product', () => {
    const [next] = apply([{ ...row, product_id: 2, product_one_per_member: 1 }], { product_id: 1 });
    expect(isOnePerMemberBenefitRow(next)).toBe(false);
    expect(apply([row], { quantity: 4 })[0].quantity).toBe(4);
  });
});
