// #3744 stage 2: the pure rule of which Products a plan may carry, by location.
import { describe, expect, it } from 'vitest';
import { isMandatoryForPlanLocation, isOnlinePlan, productFitsPlanLocation } from '../domain/planProductLocation';
import { mandatoryItemsForCategory } from '../domain/mandatoryPlanBenefits';

const base = { name: 'x', type: 'service', billing_frequency: 'once', status: 'active' };

describe('planProductLocation', () => {
  it('only the online mode is an Online plan', () => {
    expect(isOnlinePlan('online')).toBe(true);
    for (const m of ['specific_centers', 'all_centers', 'member_default_center', null, undefined]) {
      expect(isOnlinePlan(m)).toBe(false);
    }
  });

  it('an Online plan takes Online products only, a physical plan non-online ones only', () => {
    expect(productFitsPlanLocation({ online_product: 1 }, true)).toBe(true);
    expect(productFitsPlanLocation({ online_product: 0 }, true)).toBe(false);
    expect(productFitsPlanLocation({ online_product: 1 }, false)).toBe(false);
    expect(productFitsPlanLocation({}, false)).toBe(true);
  });

  it('Mandatory online decides an Online plan, Mandatory a physical one', () => {
    expect(isMandatoryForPlanLocation({ mandatory_online: 1, mandatory: 0 }, true)).toBe(true);
    expect(isMandatoryForPlanLocation({ mandatory: 1 }, true)).toBe(false);
    expect(isMandatoryForPlanLocation({ mandatory: 1 }, false)).toBe(true);
    expect(isMandatoryForPlanLocation({ mandatory_online: 1 }, false)).toBe(false);
  });

  it('mandatoryItemsForCategory picks by location, physical by default', () => {
    const items = [
      { ...base, id: 1, mandatory: 1, mandatory_online: 0 },
      { ...base, id: 2, mandatory: 0, online_product: 1, mandatory_online: 1 },
    ];
    expect(mandatoryItemsForCategory(items, 'oneoff').map((i) => i.id)).toEqual([1]);
    expect(mandatoryItemsForCategory(items, 'oneoff', true).map((i) => i.id)).toEqual([2]);
  });
});
