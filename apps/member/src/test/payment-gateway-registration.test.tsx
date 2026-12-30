// @vitest-environment jsdom
// #4870: a member starts the payment-gateway registration from their Profile, with the same
// flow as the sign-in warning's Register now (#3512). Real page and real warning; only the
// API, Clerk, the router and the app's contexts are stubbed.
import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import ProfilePage from '@/app/[locale]/profile/page';
import { PaymentGatewayWarning } from '@/components/PaymentGatewayWarning';

const REGISTER = 'POST /me/payment-method/replace-requests';
const calls: string[] = [];
let status: { default_payment_method: string; has_monei_token: boolean; registration_required: boolean } | null;
let registration: () => unknown;

const apiFetch = async (path: string, init?: { method?: string }) => {
  const call = `${init?.method ?? 'GET'} ${path}`;
  calls.push(call);
  if (call === REGISTER) return registration();
  if (path === '/me/profile') return { id: 7, name: 'Alba Roca', email: 'alba@example.com', phone: null, preferred_locale: 'en' };
  if (path === '/me/payment-requests') return [];
  if (path === '/me/payment-gateway-status') {
    if (!status) throw new Error('unavailable');
    return status;
  }
  if (path === '/me/default-payment-method') {
    const code = status?.default_payment_method ?? 'automated';
    return {
      default_payment_method: code, is_explicit: true,
      method: { code, name: code === 'automated' ? null : 'Cash', description: null, image_url: null, image_thumbnail_url: null },
    };
  }
  throw new Error(`unexpected ${call}`);
};
const client = { apiFetch };
vi.mock('@/lib/apiClient', () => ({ useApiClient: () => client }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ sessionId: 'sess_1' }), useClerk: () => ({}), useUser: () => ({ user: null }) }));
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const app = {
  isLinked: true, loading: false, accessRevoked: false, supportMode: true, gyms: [], gymId: 'g1', switchGym: vi.fn(),
  centers: [], activeCenterId: null, member: { id: 7 }, updateMember: vi.fn(),
};
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));
vi.mock('@/context/ImpersonationContext', () => ({ useImpersonation: () => ({ isImpersonating: true }) }));
const flags = { flags: {} };
vi.mock('@/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => flags, isFeatureEnabled: () => true }));
vi.mock('@/lib/useGymFormatSettings', async () => {
  const { DEFAULT_GYM_FORMAT } = await import('@/lib/gymFormat');
  return { useGymFormatSettings: () => DEFAULT_GYM_FORMAT };
});

const MISSING = { default_payment_method: 'automated', has_monei_token: false, registration_required: true };
const REGISTERED = { default_payment_method: 'automated', has_monei_token: true, registration_required: false };
const CASH = { default_payment_method: 'cash', has_monei_token: false, registration_required: false };

let root: Root | null = null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function show(component: ComponentType) {
  await act(async () => { root?.unmount(); });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root!.render(createElement(NextIntlClientProvider, {
      locale: 'en', messages, timeZone: 'UTC', children: createElement(component),
    }));
  });
  await settle();
}
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const registerNow = () => button('Register now');
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await settle(); };
const restoreFromBrowserMemory = async () => {
  await act(async () => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
  await settle();
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.length = 0;
  sessionStorage.clear();
  window.location.hash = '';
  status = MISSING;
  // jsdom follows a fragment only, so the hosted page's address is one here.
  registration = () => ({ id: 1, checkoutUrl: '#hosted-page' });
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.unstubAllGlobals(); });

describe('Members App Profile: Register now (#4870)', () => {
  it('is offered to an Automated member with no registered payment method', async () => {
    await show(ProfilePage);
    expect(document.body.textContent).toContain('Default payment method');
    expect(registerNow()).toBeTruthy();
  });

  it.each([
    ['is already registered', REGISTERED],
    ['does not pay automatically', CASH],
    ['has a status that could not be read', null],
  ])('is not offered to a member who %s', async (_name, answer) => {
    status = answer;
    await show(ProfilePage);
    expect(document.body.textContent).toContain('Default payment method');
    expect(registerNow()).toBeUndefined();
  });

  it('is gone when the member comes back registered', async () => {
    await show(ProfilePage);
    await click(registerNow()!);
    status = REGISTERED;
    await show(ProfilePage);
    expect(document.body.textContent).toContain('Default payment method');
    expect(registerNow()).toBeUndefined();
  });

  it('follows the status when Back restores the page from memory', async () => {
    await show(ProfilePage);
    await click(registerNow()!);
    expect(registerNow()).toBeUndefined();
    await restoreFromBrowserMemory();
    expect(registerNow()!.disabled).toBe(false);
    status = REGISTERED;
    await restoreFromBrowserMemory();
    expect(registerNow()).toBeUndefined();
  });
});

describe.each([['the Profile', ProfilePage], ['the sign-in warning', PaymentGatewayWarning]] as const)(
  'Register now on %s', (_name, component) => {
    it('starts one card verification and opens the hosted page it answers', async () => {
      await show(component);
      await click(registerNow()!);
      expect(calls.filter((c) => c.startsWith('POST'))).toEqual([REGISTER]);
      expect(window.location.hash).toBe('#hosted-page');
      expect(button('Opening…')!.disabled).toBe(true);
    });

    it('says it could not start, and can be pressed again', async () => {
      registration = () => { throw new Error('502'); };
      await show(component);
      await click(registerNow()!);
      expect(document.body.textContent).toContain('Could not start the registration. Please try again.');
      expect(window.location.hash).toBe('');
      expect(registerNow()!.disabled).toBe(false);
    });
  });

describe('The sign-in warning is unchanged (#3512)', () => {
  it('opens once per session, and Close dismisses it', async () => {
    await show(PaymentGatewayWarning);
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Register your payment method');
    await click(button('Close')!);
    expect(document.querySelector('[role=dialog]')).toBeNull();
    await show(PaymentGatewayWarning);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('does not open for a registered member', async () => {
    status = REGISTERED;
    await show(PaymentGatewayWarning);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });
});
