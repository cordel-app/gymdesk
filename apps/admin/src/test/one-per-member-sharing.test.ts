import { describe, expect, it } from 'vitest';
import {
  effectiveSharingType,
  newProductFormValues,
  onePerMemberChange,
  sharingTypeFollowsService,
  sharingTypeLockedToIndividual,
  productSharingLabelKey,
  productFormErrorKey,
  selectedServicesSharingLabelKey,
  toProductPayload,
} from '../app/[locale]/financials/products/productProfile';

// #3689 — One per Member forces Sharing Type Individual in the Product form
// (shared by the gym and Base Product pages).
describe('One per Member sharing type (#3689)', () => {
  const base = { ...newProductFormValues(), type: 'service' as const, professionalServiceIds: [] as number[] };

  it('enabling sets Individual and locks it; disabling unlocks without changing it', () => {
    const family = { ...base, sharing_type: 'shared' as const };
    const enabled = { ...family, ...onePerMemberChange(true) };
    expect(enabled.sharing_type).toBe('individual');
    expect(sharingTypeLockedToIndividual(enabled)).toBe(true);
    const disabled = { ...enabled, ...onePerMemberChange(false) };
    expect(sharingTypeLockedToIndividual(disabled)).toBe(false);
    expect(effectiveSharingType({ ...disabled, sharing_type: 'shared' })).toBe('shared');
  });

  it('an existing Product holding both shows and submits Individual', () => {
    const legacy = { ...base, one_per_member: true, sharing_type: 'shared' as const };
    expect(effectiveSharingType(legacy)).toBe('individual');
    expect((toProductPayload(legacy, 'sessions') as any).sharing_type).toBe('individual');
  });
});

// #4493 stage 3 — a sessions Product's sharing is each Professional Service's.
describe('a sessions Product follows the Professional Service (#4493 stage 3)', () => {
  const sessions = { ...newProductFormValues(), type: 'sessions' as const, professionalServiceIds: [] as number[] };

  it('shows no select and submits Family, linked or not; One per Member keeps Individual', () => {
    for (const ids of [[], [7]]) {
      const form = { ...sessions, professionalServiceIds: ids, sharing_type: 'individual' as const };
      expect(sharingTypeFollowsService(form)).toBe(true);
      expect(effectiveSharingType(form)).toBe('shared');
    }
    const opm = { ...sessions, ...onePerMemberChange(true) };
    expect(sharingTypeFollowsService(opm)).toBe(false);
    expect(effectiveSharingType(opm)).toBe('individual');
  });

  it('reads "Set by each Professional Service" for a Family sessions Product only', () => {
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'shared' })).toBe('sharing_by_service');
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'individual' })).toBe('sharing_individual');
    expect(productSharingLabelKey({ type: 'service', sharing_type: 'shared' })).toBe('sharing_shared');
    expect(productSharingLabelKey({ type: 'service', sharing_type: null })).toBeNull();
  });
});

// #4557 — a sessions Product's Sharing type is read from its Professional Service.
describe('Sharing type read from the selected Professional Service (#4557)', () => {
  it('shows the selected service\'s Sharing Type, refreshed with the selection', () => {
    expect(selectedServicesSharingLabelKey([])).toBe('sharing_select_service');
    expect(selectedServicesSharingLabelKey([{ sharing_type: 'family' }])).toBe('sharing_shared');
    expect(selectedServicesSharingLabelKey([{ sharing_type: 'individual' }])).toBe('sharing_individual');
    expect(selectedServicesSharingLabelKey([{}])).toBe('sharing_shared');
    expect(selectedServicesSharingLabelKey([{ sharing_type: 'family' }, { sharing_type: 'individual' }])).toBe('sharing_by_service');
  });

  it("a saved sessions Product reads the API's derived value", () => {
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'shared', service_sharing_type: 'individual' })).toBe('sharing_individual');
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'shared', service_sharing_type: 'family' })).toBe('sharing_shared');
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'shared', service_sharing_type: 'mixed' })).toBe('sharing_by_service');
    expect(productSharingLabelKey({ type: 'sessions', sharing_type: 'shared', service_sharing_type: null })).toBe('sharing_by_service');
  });

  it('blocks saving a sessions Product with no service, except One per Member', () => {
    const sessions = { ...newProductFormValues(), name: 'PT Pack', type: 'sessions' as const };
    expect(productFormErrorKey(sessions, { isSystem: false })).toBe('error_professional_service_required');
    expect(productFormErrorKey({ ...sessions, professionalServiceIds: [3] }, { isSystem: false })).toBeNull();
    expect(productFormErrorKey({ ...sessions, ...onePerMemberChange(true) }, { isSystem: false })).toBeNull();
    expect(productFormErrorKey({ ...sessions, type: 'fee' as const }, { isSystem: false })).toBeNull();
  });
});
