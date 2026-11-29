import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { BILLING_EVENT_STATUS_VALUES, billingEventStatusLabelKey } from '../app/[locale]/payments/billing-events/billingEventStatusLabel';

// #3570 — the Details panel printed `billing_events_page.status_null`: a status with no label
// must answer no key, and every key the rule can answer must exist in every locale.
describe('billingEventStatusLabelKey (#3570)', () => {
  it('labels a scheduled event and never answers a key for a missing or unknown status', () => {
    expect(billingEventStatusLabelKey({ status: 'scheduled', event_type: 'recurring_payment' }))
      .toBe('billing_events_page.status_scheduled');
    expect(billingEventStatusLabelKey({ status: null, event_type: 'adjustment' })).toBeNull();
    expect(billingEventStatusLabelKey({ status: 'bogus', event_type: 'recurring_payment' })).toBeNull();
    expect(billingEventStatusLabelKey({ status: 'paid', event_type: 'waived_billing' }))
      .toBe('billing_events_page.status_waived');
  });

  it.each(['en', 'es', 'ca'])('%s has a label for every status', (code) => {
    const page = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${code}.json`), 'utf-8')).billing_events_page;
    for (const s of BILLING_EVENT_STATUS_VALUES) expect(typeof page[`status_${s}`]).toBe('string');
  });
});
