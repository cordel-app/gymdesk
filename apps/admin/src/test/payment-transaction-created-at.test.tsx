// @vitest-environment jsdom
// #4911: each Payment Transaction of an expanded Billing Event shows its own creation date and
// time to the second, in the gym's zone and formats, in the order the API returned them.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import { DEFAULT_GYM_FORMAT, type GymFormatSettings } from '@/lib/gymFormat';

const transaction = (id: number, created_at: string, updated_at: string) => ({
  id, status: 'failed', amount: '49.90', currency: 'EUR', provider: null, provider_ref: null, source: null, attempt: id,
  response_code: null, response_message: null, notes: null, created_at, updated_at, completed_at: null,
  member_name: null, plan_name: null, card_brand: null, card_last4: null,
});
const ITEMS = [
  transaction(2, '2026-12-22T23:30:07.000Z', '2026-12-24T09:00:00.000Z'),
  transaction(1, '2026-12-22T15:40:12.000Z', '2026-12-23T09:00:00.000Z'),
];
const DETAILS = {
  id: 7, member_id: 1, event_type: 'charge', status: 'failed', amount: '49.90', currency: 'EUR',
  billing_date: '2026-12-01', created_at: '2026-12-01T08:00:00.000Z', lines: [],
};

let gym: GymFormatSettings = DEFAULT_GYM_FORMAT;
vi.mock('@/lib/useGymFormatSettings', () => ({ useGymFormatSettings: () => gym }));
const client = {
  apiFetch: async (path: string) => {
    if (path === '/payments/billing-events/7') return DETAILS;
    if (path === '/payments/billing-events/7/transactions') return { items: ITEMS };
    return { items: [] };
  },
};
vi.mock('@/lib/apiClient', () => ({ useApiClient: () => client, apiErrorMessage: String }));

import { ExpandedRow } from '@/app/[locale]/payments/billing-events/BillingEventExpandedRow';

function Row() {
  return <ExpandedRow billingEvent={{ id: 7 }} onChanged={() => {}} canWrite={false} t={useTranslations()} asCell={false} />;
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

/** The first two columns (creation, Last Updated) of every row of the Payment Transactions table. */
async function shownDates(settings: GymFormatSettings) {
  gym = settings;
  await act(async () => {
    root.render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Row /></NextIntlClientProvider>);
  });
  const toggle = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Payment Transactions'))!;
  await act(async () => toggle.click());
  const table = [...document.querySelectorAll('table')].find((el) => el.textContent?.includes('Last Updated'))!;
  return [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent));
}

it('shows each attempt’s own creation time with seconds, leaving Last Updated and the order as they were', async () => {
  expect(await shownDates(DEFAULT_GYM_FORMAT)).toEqual([
    ['23/12/2026 00:30:07', '24/12/2026 10:00'],
    ['22/12/2026 16:40:12', '23/12/2026 10:00'],
  ]);
});

it('follows the gym’s zone, date format and 12h clock', async () => {
  const settings = { ...DEFAULT_GYM_FORMAT, time_zone: 'America/Bogota', date_format: 'MM/DD/YYYY', time_format: '12h' };
  expect(await shownDates(settings)).toEqual([
    ['12/22/2026 06:30:07 PM', '12/24/2026 04:00 AM'],
    ['12/22/2026 10:40:12 AM', '12/23/2026 04:00 AM'],
  ]);
});
