// #4033 — the Admin reads the API's refusal to activate a Plan or a Promotion
// over an Inactive or Deleted Product and words it from locale keys.
import { describe, expect, it } from 'vitest';
import { inactiveProductsMessage, inactiveProductsOf } from '@/lib/inactiveProducts';

const t = (key: string, values?: Record<string, string | number>) =>
  `${key}${values ? JSON.stringify(values) : ''}`;

const refusal = {
  status: 409,
  body: {
    code: 'inactive_products',
    products: [{ id: 1, name: 'Towel', status: 'deleted' }, { id: 2, name: 'Locker', status: 'inactive' }],
  },
};

describe('inactiveProducts', () => {
  it('recognises the refusal by status and code only', () => {
    expect(inactiveProductsOf(refusal)).toHaveLength(2);
    expect(inactiveProductsOf({ status: 409, body: { code: 'other' } })).toBeNull();
    expect(inactiveProductsOf({ status: 400, body: refusal.body })).toBeNull();
    expect(inactiveProductsOf(new Error('x'))).toBeNull();
  });

  it('names every blocking Product with its status', () => {
    const msg = inactiveProductsMessage(refusal, 'membership_plan', t)!;
    expect(msg.startsWith('activation_blocked_plan')).toBe(true);
    expect(msg).toContain('blocking_product_deleted');
    expect(msg).toContain('Towel');
    expect(msg).toContain('blocking_product_inactive');
    expect(inactiveProductsMessage(refusal, 'promotion', t)!.startsWith('activation_blocked_promotion')).toBe(true);
    expect(inactiveProductsMessage({ status: 500 }, 'promotion', t)).toBeNull();
  });
});
