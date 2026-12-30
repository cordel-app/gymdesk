// @vitest-environment jsdom
// #4856: a thumbnail of the Members table opens a modal of that Member (name, square photo,
// key facts with solid icons) and closing it leaves the table as it was. Real page, real providers.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import MembersPage from '@/app/[locale]/members/page';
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
  useRouter: () => router, useSearchParams: () => params, usePathname: () => '/en/members', useParams: () => ({ locale: 'en' }),
}));

const base = {
  account_status: 'active', enrollment_status: 'active', payment_status: null, access_rights: 'granted',
  clerk_user_id: 'u', invitation_id: null, is_new_member: false, created_at: '2026-01-02T10:00:00.000Z',
  modified_at: 'v1', notes: 'Pays late', health_notes: 'Knee injury', gender: 'Woman', emergency_contact: null,
};
const ALBA = {
  ...base, id: 1, name: 'Alba Roca', first_name: 'Alba', last_name: 'Roca', email: 'alba@example.com', phone: '600111222',
  date_of_birth: '1990-05-04T00:00:00.000Z', address: 'Carrer Major 1', nif_nie_passport: '12345678Z',
  image_url: 'https://img.example/alba.webp', image_thumbnail_url: 'https://img.example/alba-thumbnail.webp',
};
// #4781: a role with no use for them receives neither the address nor the document.
const BRUNO = {
  ...base, id: 2, name: 'Bruno Gil', first_name: 'Bruno', last_name: 'Gil', email: 'bruno@example.com', phone: null,
  date_of_birth: null, image_url: null, image_thumbnail_url: null,
};

const api = vi.fn(async (url: string) => {
  const path = String(url).replace('/api/proxy', '').split('?')[0];
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (path === '/gyms') return answer([{ id: 'g1', name: 'Gym', role: 'admin', roles: ['admin'] }]);
  if (path === '/feature-flags' || path === '/system/localization') return answer({});
  if (path === '/members') return answer([ALBA, BRUNO]);
  // An expanded card's own reads are not under test.
  if (path.startsWith('/members/')) return new Response('{}', { status: 404 });
  return answer([]);
});

let root: Root;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const thumbnail = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Open ${name}’s profile"]`)!;
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
const rows = () => [...document.querySelectorAll('[aria-expanded]')].filter((el) => el.getAttribute('role') === 'button');
const click = (el: HTMLElement) => act(async () => { el.focus(); el.click(); });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', api);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ToastProvider><ImpersonationProvider><GymProvider><CenterProvider><FeatureFlagsProvider>
          <MembersPage />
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

describe('#4856 the member profile modal', () => {
  it('opens the clicked Member with the full-size photo in a square and their facts', async () => {
    await click(thumbnail('Alba Roca'));
    const modal = dialog()!;
    expect(modal.querySelector('h2')!.textContent).toBe('Alba Roca');
    const img = modal.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://img.example/alba.webp?v=v1');
    expect(img.style.aspectRatio).toBe('1 / 1');
    expect(img.style.maxWidth).toBe('1080px');
    for (const text of ['alba@example.com', '600111222', 'Woman', 'Carrer Major 1', '12345678Z']) {
      expect(modal.textContent).toContain(text);
    }
    expect(modal.textContent).not.toContain('Bruno');
    // Free notes and health notes stay in the Member's card.
    expect(modal.textContent).not.toMatch(/Pays late|Knee injury/);
  });

  it('puts one solid icon, in a Theme colour, before every fact', async () => {
    await click(thumbnail('Alba Roca'));
    const items = [...dialog()!.querySelectorAll('li')];
    expect(items).toHaveLength(7);
    for (const item of items) {
      const svg = item.firstElementChild!.querySelector('svg')!;
      expect(svg.getAttribute('fill')).toBe('currentColor');
      expect(svg.getAttribute('stroke')).toBeNull();
      expect((item.firstElementChild as HTMLElement).style.color).toContain('var(--gd-link');
    }
  });

  it('works for a Member with no photo, and does not draw what the reader may not receive', async () => {
    await click(thumbnail('Bruno Gil'));
    const modal = dialog()!;
    expect(modal.querySelector('img')).toBeNull();
    expect(modal.textContent).toContain('No photo');
    expect(modal.textContent).not.toMatch(/Address|Passport/);
    expect(modal.textContent).toContain('Phone—');
  });

  it('shows the placeholder when the photo cannot be loaded', async () => {
    await click(thumbnail('Alba Roca'));
    await act(async () => { dialog()!.querySelector('img')!.dispatchEvent(new Event('error')); });
    expect(dialog()!.querySelector('img')).toBeNull();
    expect(dialog()!.textContent).toContain('No photo');
  });

  it('closes by Close, Escape or the backdrop, back on the table with no row changed and no new list read', async () => {
    const reads = () => api.mock.calls.filter(([url]) => /\/members(\?|$)/.test(String(url))).length;
    const before = reads();
    const ways = [
      () => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Close')!.click(),
      () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
      () => dialog()!.parentElement!.click(),
    ];
    for (const close of ways) {
      await click(thumbnail('Alba Roca'));
      expect(dialog()).not.toBeNull();
      await act(async () => { close(); });
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(thumbnail('Alba Roca'));
    }
    expect(rows().map((r) => r.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    expect(reads()).toBe(before);
  });

  it('keeps Enter on the thumbnail its own, and the rest of the row expanding', async () => {
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { thumbnail('Alba Roca').dispatchEvent(enter); });
    // The row would have prevented the button's own click and expanded instead.
    expect(enter.defaultPrevented).toBe(false);
    expect(rows()[0].getAttribute('aria-expanded')).toBe('false');
    await click(rows()[0] as HTMLElement);
    expect(rows()[0].getAttribute('aria-expanded')).toBe('true');
    expect(dialog()).toBeNull();
  });
});
