// @vitest-environment jsdom
// #4865: a confirmation that fails keeps its error line in the modal and adds, under it, the step that
// failed, the reason when known and the request id; nothing else of the answer is drawn.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import { ReviewChangesModal } from '@/app/[locale]/members/ReviewChangesModal';
import { CenterProvider } from '@/context/CenterContext';
import { FeatureFlagsProvider } from '@/context/FeatureFlagsContext';
import { GymProvider } from '@/context/GymContext';
import { ImpersonationProvider } from '@/context/ImpersonationContext';

const auth = { isLoaded: true, isSignedIn: true, getToken: async () => 'token' };
const user = { user: { id: 'admin', publicMetadata: {} } };
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth, useUser: () => user }));
const router = { push: vi.fn(), replace: vi.fn() };
const params = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => router, useSearchParams: () => params, usePathname: () => '/en/members', useParams: () => ({ locale: 'en' }),
}));

const REQUEST_ID = '3f0c1c1e-8a53-4f0e-9a44-0d1f3f1f2b6a';
let confirmation: { status: number; body: unknown };
const api = vi.fn(async (url: string, init?: RequestInit) => {
  const path = String(url).replace('/api/proxy', '').split('?')[0];
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (init?.method === 'POST') return answer(confirmation.body, confirmation.status);
  if (path === '/gyms') return answer([{ id: 'g1', name: 'Gym', role: 'admin', roles: ['admin'] }]);
  if (path === '/product-sets/7/review') return answer({ changes: [], amount_due: 0, currency: 'EUR', payment_methods: [] });
  if (path === '/product-sets/7/billing-event-simulation') return answer({ error: 'none' }, 404);
  return answer(path === '/feature-flags' || path === '/system/localization' ? {} : []);
});

let root: Root;
let committed: ReturnType<typeof vi.fn>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const detail = () => document.querySelector('[data-confirmation-error-detail]')?.textContent ?? null;

async function confirm(answer: { status: number; body: unknown }, locale: 'en' | 'es' = 'en') {
  confirmation = answer;
  const messages = locale === 'en' ? en : es;
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <ImpersonationProvider><GymProvider><FeatureFlagsProvider><CenterProvider>
          <ReviewChangesModal productSetId={7} open onClose={() => {}} onCommitted={committed as any} />
        </CenterProvider></FeatureFlagsProvider></GymProvider></ImpersonationProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
  await settle();
  await press(messages.members.review_confirm);
}
async function press(label: string) {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label)!;
  await act(async () => { button.click(); });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', api);
  committed = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('a failed confirmation in the Review your changes modal (#4865)', () => {
  it('keeps the standard message and adds the step, the reason and the request id', async () => {
    await confirm({ status: 500, body: {
      error: 'Internal server error',
      diagnostic: { stage: 'generate_billing_events', reason: 'data_busy', request_id: REQUEST_ID },
    } });
    expect(document.body.textContent).toContain('Internal server error');
    expect(detail()).toBe('Failed step: creating the upcoming billing events. '
      + `The data was being changed by another operation at the same time. Wait a moment and try again.Request ID: ${REQUEST_ID}`);
    expect(committed).not.toHaveBeenCalled();
  });

  it('is worded in the language of the screen', async () => {
    await confirm({ status: 500, body: { error: 'Internal server error', diagnostic: { stage: 'confirm_cart', reason: null, request_id: REQUEST_ID } } }, 'es');
    expect(detail()).toBe(`Paso que ha fallado: confirmar el carrito.ID de solicitud: ${REQUEST_ID}`);
  });

  it('shows only the request id when nothing else is known', async () => {
    await confirm({ status: 500, body: { error: 'Internal server error', diagnostic: { stage: null, reason: null, request_id: REQUEST_ID } } });
    expect(detail()).toBe(`Request ID: ${REQUEST_ID}`);
  });

  it('never draws a text of the answer, only codes it can word', async () => {
    await confirm({ status: 500, body: {
      error: 'Internal server error',
      diagnostic: { stage: 'SELECT * FROM members', reason: 'unworded_reason', request_id: '<at db.ts:12>', stack: 'Error: at pool', sql: 'SELECT 1' },
    } });
    expect(document.body.textContent).toContain('Internal server error');
    expect(document.body.textContent).not.toMatch(/SELECT|unworded|db\.ts|at pool/);
    expect(detail()).toBeNull();
  });

  it('adds nothing to an error with no detail, and clears the previous one on a new attempt', async () => {
    await confirm({ status: 500, body: { error: 'Internal server error', diagnostic: { stage: 'confirm_cart', reason: null, request_id: REQUEST_ID } } });
    expect(detail()).not.toBeNull();
    confirmation = { status: 409, body: { error: 'draft_expired' } };
    await press(en.members.review_confirm);
    expect(document.body.textContent).toContain(en.members.review_error_expired);
    expect(detail()).toBeNull();
  });

  it('a confirmation that works closes as before', async () => {
    await confirm({ status: 200, body: {} });
    expect(committed).toHaveBeenCalledWith({ activated: true, checkoutUrl: null, outcome: 'activated' });
    expect(detail()).toBeNull();
  });
});
