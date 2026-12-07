import { describe, it, expect } from 'vitest';
import { declinedBenefitsPayload, declinedOptionalKeys, toggleOptionalKey } from '../lib/memberPlanCatalogue';

describe('optional Products are unselected until added (#4042)', () => {
  const benefits = [
    { section: 'periodical' as const, product_id: 1, product_name: 'Fee pack', mandatory: true },
    { section: 'periodical' as const, product_id: 2, product_name: 'Locker', mandatory: false },
    { section: 'oneoff' as const, product_id: 3, product_name: 'Towel', mandatory: false },
  ];

  it('declines every optional line by default and never a mandatory one', () => {
    expect(declinedOptionalKeys(benefits, new Set())).toEqual(['periodical:2', 'oneoff:3']);
  });

  it('Add then Remove toggles one selection that drives the request', () => {
    const added = toggleOptionalKey([], 'periodical:2');
    expect(added).toEqual(['periodical:2']);
    const declined = declinedOptionalKeys(benefits, new Set(added));
    expect(declinedBenefitsPayload(benefits, new Set(declined))).toEqual([{ section: 'oneoff', product_id: 3 }]);
    expect(toggleOptionalKey(added, 'periodical:2')).toEqual([]);
  });
});
