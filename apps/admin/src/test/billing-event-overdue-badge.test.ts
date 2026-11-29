import { describe, expect, it } from 'vitest';
import { STATUS_COLORS } from '../app/[locale]/payments/billing-events/BillingEventExpandedRow';

// #3603 — Admin → Payments → Billing Events: an Overdue event reads in the Failed red,
// not the neutral fallback grey.
describe('Billing Event status badge (#3603)', () => {
  it('paints Overdue with exactly the Failed tone', () => {
    expect(STATUS_COLORS.overdue).toEqual(STATUS_COLORS.failed);
  });
});
