import { describe, expect, it } from 'vitest';
import {
  effectiveSharingType,
  newProductFormValues,
  onePerMemberChange,
  sharingTypeLockedToIndividual,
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
