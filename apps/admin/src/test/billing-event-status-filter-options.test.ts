import { describe, it, expect } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import {
  BILLING_EVENT_STATUS_VALUES,
  billingEventStatusFilterOptions,
} from '../app/[locale]/payments/billing-events/billingEventStatusLabel';
import { extendedStatusKeys } from '../app/[locale]/payments/billing-events/receiptsInvoicesView';

// #4166: the Status filter offered `refunded`, `partially_refunded`, `expired_24h`
// and `overdue` with no label (blank checkboxes), because the page kept a label
// map of its own that stopped at six statuses.
function lookup(messages: any, key: string): unknown {
  return key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), messages);
}

describe('#4166 Billing Events Status filter options', () => {
  it('offers every primary status, once, in the declared order', () => {
    expect(billingEventStatusFilterOptions().map((o) => o.value)).toEqual([...BILLING_EVENT_STATUS_VALUES]);
  });

  it.each([['en', en], ['es', es], ['ca', ca]])('gives every option a non-blank %s label', (_l, messages) => {
    for (const o of billingEventStatusFilterOptions()) {
      const label = lookup(messages, o.labelKey);
      expect(typeof label, o.labelKey).toBe('string');
      expect((label as string).trim(), o.labelKey).not.toBe('');
    }
  });

  it('never offers an Extended Status value as a Status option', () => {
    const values = billingEventStatusFilterOptions().map((o) => o.value);
    const extended = extendedStatusKeys({ payment_type: 'partial', refund_type: 'full' })
      .concat(extendedStatusKeys({ payment_type: 'full', refund_type: 'partial' }));
    for (const k of extended) expect(values).not.toContain(k.replace(/^op_/, ''));
  });

  it('labels the Extended Status group in every language', () => {
    for (const m of [en, es, ca]) expect(lookup(m, 'billing_events_page.extended_status')).toBeTruthy();
  });
});
