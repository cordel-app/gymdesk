import { describe, expect, it } from 'vitest';
import { refreshStatusErrorKey, refreshStatusPath } from '../app/[locale]/payments/billing-events/paymentStatusRefresh';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';

describe('#4122 refresh payment status (Admin)', () => {
  it('words each refusal the API answers, and anything else generically', () => {
    expect(refreshStatusErrorKey({ body: { error: 'lookup_failed' } })).toBe('refresh_status_error_lookup_failed');
    expect(refreshStatusErrorKey({ body: { error: 'payment_mismatch' } })).toBe('refresh_status_error_payment_mismatch');
    expect(refreshStatusErrorKey({ body: { error: 'something_else' } })).toBe('refresh_status_error_generic');
    expect(refreshStatusErrorKey(new Error('network'))).toBe('refresh_status_error_generic');
  });

  it('posts to the transaction or to the Billing Event route', () => {
    expect(refreshStatusPath({ transactionId: 7 })).toBe('/payments/transactions/7/refresh-status');
    expect(refreshStatusPath({ billingEventId: 9 })).toBe('/payments/billing-events/9/refresh-status');
  });

  it('has every key it can produce in the three locales', () => {
    const keys = ['refresh_status', 'refresh_status_running', 'col_tx_actions',
      ...['lookup_failed', 'not_refreshable', 'payment_mismatch', 'generic'].map((c) => `refresh_status_error_${c}`)];
    for (const loc of [en, es, ca] as any[]) {
      for (const k of keys) expect(typeof loc.billing_events_page[k]).toBe('string');
    }
  });
});
