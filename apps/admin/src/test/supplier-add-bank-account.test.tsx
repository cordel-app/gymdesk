// @vitest-environment jsdom
// #4857: a supplier's bank account is added from its expanded Bank accounts section, not from its ⋮ menu.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import SuppliersPage from '@/app/[locale]/finance/suppliers/page';
import { ToastProvider } from '@/components/Toast';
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
  useRouter: () => router, useSearchParams: () => params, usePathname: () => '/en/finance/suppliers', useParams: () => ({ locale: 'en' }),
}));

const supplier = (id: number, name: string) => ({
  id, name, supplier_type: 'company', status: 'active', tax_id: null, category_id: null, category_name: null,
  created_at: '2026-01-02T10:00:00.000Z', created_by: 'Ada', modified_at: null, modified_by: null,
});

let role: string;
const posts: { path: string; body: any }[] = [];
const api = vi.fn(async (url: string, init?: RequestInit) => {
  const path = String(url).replace('/api/proxy', '').split('?')[0];
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(String(init.body)) }); return answer({}); }
  if (path === '/gyms') return answer([{ id: 'g1', name: 'Gym', role, roles: [role] }]);
  if (path === '/feature-flags' || path === '/system/localization') return answer({});
  if (path === '/suppliers') return answer({ items: [supplier(1, 'Aigua SL'), supplier(2, 'Llum SA')], total: 2, limit: 50, offset: 0 });
  if (path === '/suppliers/options') return answer({ countries: [], currencies: [], categories: [] });
  if (path.endsWith('/bank-accounts')) return answer({ items: [] });
  return answer([]);
});

let root: Root;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const buttons = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await settle(); };
const type = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const expandAll = async () => {
  const rows = document.querySelectorAll<HTMLElement>('button[aria-label="Expand"]');
  expect(rows).toHaveLength(2);
  for (const row of rows) await click(row);
};

async function open(as: string) {
  role = as;
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ImpersonationProvider><GymProvider><FeatureFlagsProvider><CenterProvider><ToastProvider>
          <SuppliersPage />
        </ToastProvider></CenterProvider></FeatureFlagsProvider></GymProvider></ImpersonationProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', api);
  posts.length = 0;
  localStorage.clear();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('adding a supplier bank account (#4857)', () => {
  it('is an action of each expanded supplier and saves to that supplier', async () => {
    await open('admin');
    await click(document.querySelector<HTMLElement>('button[aria-label*="Aigua SL"]')!);
    expect(document.body.textContent).toContain('Details');
    expect(document.body.textContent).not.toContain('Add bank account');
    await click(document.body);

    await expandAll();
    const add = buttons('Add bank account');
    expect(add).toHaveLength(2);
    await click(add[1]);
    expect(document.getElementById('supplier-1-account-new-iban')).toBeNull();
    expect(add[1].disabled).toBe(true);

    await type(document.getElementById('supplier-2-account-new-account_holder') as HTMLInputElement, 'Llum SA');
    await type(document.getElementById('supplier-2-account-new-iban') as HTMLInputElement, 'ES9121000418450200051332');
    await click(buttons('Save')[0]);
    expect(posts).toEqual([{
      path: '/suppliers/2/bank-accounts',
      body: expect.objectContaining({ account_holder: 'Llum SA', iban: 'ES9121000418450200051332' }),
    }]);
    expect(document.getElementById('supplier-2-account-new-iban')).toBeNull();
    expect(add[1].disabled).toBe(false);
  });

  it('is disabled for a role that only reads Finance', async () => {
    await open('accountant');
    await expandAll();
    expect(buttons('Add bank account').map((b) => b.disabled)).toEqual([true, true]);
  });
});
