import { describe, expect, it } from 'vitest';
import {
  focusPlanGrantFromSearch, merchandiseOriginLabelKey, planGrantDeliveryPath, planMerchandiseHref, purchaseDeliveryPath,
} from '../lib/merchandiseDelivery';
import { homeMerchandiseRows } from '../lib/homeDashboard';

describe('#4206 stage 4 — Merchandise a plan includes, in the Admin', () => {
  it('sends a plan grant to its own routes and a purchase to the member\'s', () => {
    expect(planGrantDeliveryPath(9)).toBe('/plan-merchandise/9');
    expect(purchaseDeliveryPath(7, 42)).toBe('/members/7/product-purchases/42');
  });

  it('opens the parent plan in its owner\'s Products tab, focused on the grant', () => {
    const href = planMerchandiseHref(3, 120, 9, 'es');
    expect(href).toBe('/es/members?member=3&tab=products_services&plan=120&grant=9');
    const search = href.slice(href.indexOf('?'));
    expect(focusPlanGrantFromSearch(search, 3)).toEqual({ planId: 120, grantId: 9 });
    expect(focusPlanGrantFromSearch(search, '3')).toEqual({ planId: 120, grantId: 9 });
    // Another member's card ignores it; an unusable plan focuses nothing; no grant still opens the plan.
    expect(focusPlanGrantFromSearch(search, 4)).toBeNull();
    expect(focusPlanGrantFromSearch('?member=3&plan=x', 3)).toBeNull();
    expect(focusPlanGrantFromSearch('?member=3&plan=120', 3)).toEqual({ planId: 120, grantId: null });
  });

  it('lists one Home row per beneficiary grant beside the purchases, each with its own target', () => {
    const grant = (id: number, memberId: number, name: string) => ({
      id, user_membership_id: 120, member_id: memberId, member_name: name, product_id: 5, product_name: 'T-shirt',
      granted_at: '2026-12-01T10:00:00.000Z', delivery_status: 'pending', purchased_quantity: 1,
      delivered_quantity: 0, remaining_quantity: 1, origin: 'plan' as const, plan_owner_member_id: 3,
    });
    const rows = homeMerchandiseRows({
      merchandise_deliveries: [{
        purchase_id: 42, member_id: 7, member_name: 'Ana', product_name: 'Bottle', purchased_at: null,
        delivery_status: 'partially_delivered', purchased_quantity: 3, delivered_quantity: 1, remaining_quantity: 2,
      }],
      plan_merchandise_deliveries: [grant(9, 3, 'Owner'), grant(10, 4, 'Kid'), grant(11, 5, 'Partner')],
    }, 'en');
    expect(rows.map((r) => r.key)).toEqual(['purchase-42', 'plan-9', 'plan-10', 'plan-11']);
    expect(rows[0]).toMatchObject({ origin: 'purchase', delivery_path: '/members/7/product-purchases/42' });
    // Each beneficiary's row names that member and delivers to that grant alone…
    expect(rows[2]).toMatchObject({ origin: 'plan', member_id: 4, member_name: 'Kid', delivery_path: '/plan-merchandise/10' });
    // …while View opens the parent plan in the owner's card.
    expect(rows[2].view_href).toBe('/en/members?member=3&tab=products_services&plan=120&grant=10');
  });

  it('#4206 stage 5 — labels a Promotion\'s grant as Promotion and keeps its plan as the View target', () => {
    const rows = homeMerchandiseRows({
      plan_merchandise_deliveries: [{
        id: 12, user_membership_id: 120, member_id: 3, member_name: 'Owner', product_id: 6, product_name: 'Cap',
        granted_at: null, delivery_status: 'pending', purchased_quantity: 2, delivered_quantity: 0, remaining_quantity: 2,
        origin: 'plan', grant_origin: 'promotion', plan_owner_member_id: 3,
      }],
    }, 'en');
    expect(rows[0]).toMatchObject({ origin: 'promotion', delivery_path: '/plan-merchandise/12' });
    expect(merchandiseOriginLabelKey(rows[0].origin)).toBe('merchandise_origin_promotion');
    expect(rows[0].view_href).toBe('/en/members?member=3&tab=products_services&plan=120&grant=12');
  });

  it('is empty when neither list is present', () => {
    expect(homeMerchandiseRows({}, 'en')).toEqual([]);
  });
});
