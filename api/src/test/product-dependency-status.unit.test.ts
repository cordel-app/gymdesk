// #4033 — the pure rules of `domain/productDependencyStatus.ts`.
import { describe, expect, it } from 'vitest';
import {
  blockingProducts, deactivatedByProductDelete, inactiveProductsBody, isActivation,
} from '../domain/productDependencyStatus';

describe('productDependencyStatus', () => {
  it('reports deleted before inactive and ignores active Products', () => {
    expect(blockingProducts([
      { id: 1, name: 'B', status: 'active', deleted_at: null },
      { id: 2, name: 'A', status: 'inactive', deleted_at: null },
      { id: 3, name: 'C', status: 'inactive', deleted_at: new Date() },
      { id: 2, name: 'A', status: 'inactive', deleted_at: null },
    ])).toEqual([
      { id: 2, name: 'A', status: 'inactive' },
      { id: 3, name: 'C', status: 'deleted' },
    ]);
  });

  it('treats only a move into Active as an activation', () => {
    expect(isActivation('inactive', 'active')).toBe(true);
    expect(isActivation('draft', 'active')).toBe(true);
    expect(isActivation('active', 'active')).toBe(false);
    expect(isActivation('inactive', undefined)).toBe(false);
  });

  it('deactivates every Plan not already Inactive and only Active Promotions', () => {
    expect(deactivatedByProductDelete('membership_plan', 'active')).toBe(true);
    expect(deactivatedByProductDelete('membership_plan', 'draft')).toBe(true);
    expect(deactivatedByProductDelete('membership_plan', 'inactive')).toBe(false);
    expect(deactivatedByProductDelete('promotion', 'active')).toBe(true);
    expect(deactivatedByProductDelete('promotion', 'expired')).toBe(false);
    expect(deactivatedByProductDelete('promotion', 'inactive')).toBe(false);
  });

  it('names every blocking Product in the 409 body', () => {
    const body = inactiveProductsBody('promotion', [{ id: 1, name: 'Towel', status: 'deleted' }]);
    expect(body.code).toBe('inactive_products');
    expect(body.error).toContain('Towel (deleted)');
  });
});
