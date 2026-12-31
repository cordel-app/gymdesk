// @vitest-environment jsdom
// #4879: the Admin's event details show the intensity as flames, and N/A when it has none.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/base/en.json';
import { EventDayDetailsModal } from '@/app/[locale]/calendar/EventDayDetailsModal';
import { eventDayDetails } from '@/app/[locale]/calendar/eventDayDetails';

// The gym's settings come from the API.
vi.mock('@/lib/useGymFormatSettings', async () => {
  const { DEFAULT_GYM_FORMAT } = await import('@/lib/gymFormat') as any;
  return { useGymFormatSettings: () => DEFAULT_GYM_FORMAT };
});

let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

function open(intensity_level: number | null): HTMLElement {
  act(() => root.render(
    <NextIntlClientProvider locale="en" messages={en as any} timeZone="UTC">
      <EventDayDetailsModal details={eventDayDetails({ intensity_level }, 'Spin')} onClose={() => {}} />
    </NextIntlClientProvider>,
  ));
  return document.querySelector<HTMLElement>('[data-testid="event-day-details"]')!;
}

describe('Calendar event details', () => {
  it('fills as many flames as the event intensity and names the value', () => {
    const details = open(4);
    expect(details.querySelectorAll('[data-flame="on"]')).toHaveLength(4);
    expect(details.querySelectorAll('[data-flame="off"]')).toHaveLength(1);
    expect(details.querySelector('[data-intensity]')!.getAttribute('aria-label')).toBe('Intensity 4 of 5');
  });

  it('reads N/A for an event with no intensity', () => {
    const details = open(null);
    expect(details.querySelector('[data-flame]')).toBeNull();
    expect(details.textContent).toContain('N/A');
  });
});
