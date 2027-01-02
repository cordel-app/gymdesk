// @vitest-environment jsdom
// #4922: on Home's "Billing events that need attention" card, a click anywhere on a row opens
// that row's Billing Event, never the member's record. Real page, real providers.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import HomePage from '@/app/[locale]/home/page';
import { ToastProvider } from '@/components/Toast';
import { CenterProvider } from '@/context/CenterContext';
import { FeatureFlagsProvider } from '@/context/FeatureFlagsContext';
import { GymProvider } from '@/context/GymContext';
import { ImpersonationProvider } from '@/context/ImpersonationContext';

const auth = { isLoaded: true, isSignedIn: true, getToken: async () => 'token' };
const user = { user: { id: 'manager', publicMetadata: {} } };
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth, useUser: () => user }));
const router = { push: vi.fn(), replace: vi.fn() };
const params = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => router, useSearchParams: () => params, usePathname: () => '/en/home', useParams: () => ({ locale: 'en' }),
}));

// Two events of one member, and one of a member somebody else pays for.
const EVENTS = [
  { billing_event_id: 41, member_id: 7, payer_member_id: 7, member_name: 'Alba Roca', status: 'failed', billing_date: '2026-12-01', retry_count: 2, max_retries: 6, amount: 50, failure_message: 'Card expired' },
  { billing_event_id: 42, member_id: 7, payer_member_id: 7, member_name: 'Alba Roca', status: 'overdue', billing_date: '2026-12-15', retry_count: 0, max_retries: 6, amount: 35, failure_message: null },
  { billing_event_id: 43, member_id: 8, payer_member_id: 9, member_name: null, status: 'failed', billing_date: '2026-12-20', retry_count: 0, max_retries: null, amount: 20, failure_message: null },
];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const api = vi.fn(async (input: RequestInfo | URL) => {
  const path = String(input).replace('/api/proxy', '').split('?')[0];
  if (path === '/gyms') return json([{ id: 'g1', name: 'Gym', role: 'manager', roles: ['manager'] }]);
  if (path === '/feature-flags' || path === '/system/localization') return json({});
  if (path === '/dashboard/home') {
    return json({ date: '2027-01-02', today: '2027-01-02', time_zone: 'Europe/Madrid', access: { members: true, classes: true, payments: true }, cards: {}, tasks: [], problem_billing_events: { count: 3, events: EVENTS } });
  }
  return json([]);
});

let root: Root;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const row = (id: number) => document.querySelector<HTMLElement>(`[data-testid="home-pending-event-${id}"]`)!;
const eventPath = (id: number) => `/en/payments/billing-events?id=${id}`;

/** Where the browser would go from a click on `el`; the navigation itself is stopped. */
async function destinationOf(el: Element): Promise<string | null> {
  let href: string | null = null;
  const stop = (ev: MouseEvent) => {
    href = (ev.target as Element).closest('a')?.getAttribute('href') ?? null;
    ev.preventDefault();
  };
  document.addEventListener('click', stop, { capture: true });
  await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  document.removeEventListener('click', stop, { capture: true });
  return href;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', api);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ToastProvider><ImpersonationProvider><GymProvider><CenterProvider><FeatureFlagsProvider>
          <HomePage />
        </FeatureFlagsProvider></CenterProvider></GymProvider></ImpersonationProvider></ToastProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
  await settle();
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('#4922 a Billing Event row on Home', () => {
  it.each(['Alba Roca', 'Due ', 'Attempts: 2/6', 'Card expired', '50', 'Failed'])('opens the event from a click on "%s"', async (text) => {
    const part = [...row(41).querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent!.includes(text));
    expect(part, text).toBeDefined();
    expect(await destinationOf(part!)).toBe(eventPath(41));
    expect(router.push).not.toHaveBeenCalled();
  });

  it('opens its own event from every row, its empty space included', async () => {
    for (const { billing_event_id: id } of EVENTS) {
      for (const el of [row(id), ...row(id).querySelectorAll('*')]) expect(await destinationOf(el)).toBe(eventPath(id));
    }
  });

  it('is one keyboard stop, named by what it shows', () => {
    for (const { billing_event_id: id } of EVENTS) {
      const el = row(id);
      el.focus();
      expect(document.activeElement).toBe(el);
      expect(el.tagName).toBe('A');
      expect(el.querySelector('a, button, [tabindex], [role=button]')).toBeNull();
      expect(el.getAttribute('aria-label')).toBeNull();
    }
    expect(row(41).textContent).toMatch(/Alba Roca.*#41.*Card expired.*50.*Failed/);
  });
});
