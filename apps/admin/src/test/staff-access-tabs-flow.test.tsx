// @vitest-environment jsdom
// #4840: saving Settings → Gym Settings → Trainers and Nutritionists shows and hides the Assigned
// Staff and Assigned Members tabs through the real providers, with no page reload.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../locales/base/en.json';
import { StaffMemberAccessSection } from '@/app/[locale]/gym-settings/StaffMemberAccessSection';
import MembersPage from '@/app/[locale]/members/page';
import { MemberAssignedStaff } from '@/app/[locale]/members/MemberAssignedStaff';
import { StaffAssignedMembers } from '@/app/[locale]/staff/StaffAssignedMembers';
import { AssignmentsView } from '@/components/AssignmentsView';
import { NavPageTabs } from '@/components/NavPageTabs';
import { ToastProvider } from '@/components/Toast';
import { CenterProvider } from '@/context/CenterContext';
import { FeatureFlagsProvider } from '@/context/FeatureFlagsContext';
import { GymProvider } from '@/context/GymContext';
import { ImpersonationProvider } from '@/context/ImpersonationContext';

const auth = { isLoaded: true, isSignedIn: true, getToken: async () => 'token' };
const user = { user: { id: 'manager', publicMetadata: {} } };
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth, useUser: () => user }));
const router = { push: vi.fn(), replace: vi.fn() };
let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/en/members',
}));

/** The API: one gym, whose setting the PUT changes, and what each view answers. */
let access: 'all' | 'assigned';
let role: string;
let gymsStatus: number;
let flags: Record<string, boolean>;
const api = vi.fn(async (url: string, init?: RequestInit) => {
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const path = String(url).replace('/api/proxy', '').split('?')[0];
  if (path === '/gyms') return answer([{ id: 'g1', name: 'Gym', role, roles: [role], staff_member_access: access }], gymsStatus);
  if (path === '/feature-flags') return answer(flags);
  if (path === '/system/gym-settings/staff-member-access') {
    access = JSON.parse(String(init?.body)).staff_member_access;
    return answer({ staff_member_access: access });
  }
  const relation = { is_permanent: true, assigned: true, from_sessions: false };
  if (path === '/members/assigned-staff') return answer({ items: [{ id: 1, name: 'Alba', staff: [{ id: 2, name: 'Ana Coach', ...relation }] }] });
  if (String(url).endsWith('/staff/assigned-members?staff_id=9')) return answer({ items: [] });
  if (path === '/members') return answer([{ id: 1, name: 'Alba', first_name: 'Alba', email: 'alba@example.com', created_at: '2026-01-01T00:00:00Z' }]);
  if (path === '/members/1/default-payment-method') return answer({ default_payment_method: 'automated', options: [] });
  if (path === '/members/1/assigned-staff') return answer({ items: [{ id: 2, name: 'Ana Coach', ...relation }] });
  if (path === '/staff/assigned-members') return answer({ items: [{ id: 2, name: 'Ana Coach', members: [{ id: 1, name: 'Alba', ...relation }] }] });
  return answer([]);
});

let root: Root;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const tabs = (page: string) => [...document.querySelectorAll(`#${page} [role=tab]`)].map((el) => el.textContent);
const click = async (text: string) => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
  await act(async () => { button.click(); });
  await settle();
};
async function open(children: React.ReactNode) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ToastProvider><ImpersonationProvider><GymProvider><CenterProvider><FeatureFlagsProvider>
          {children}
        </FeatureFlagsProvider></CenterProvider></GymProvider></ImpersonationProvider></ToastProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
}
const openStrips = () => open(
  <>
    <StaffMemberAccessSection saved={access} canWrite onSaved={() => {}} />
    <div id="members"><NavPageTabs page="members" active="members" /></div>
    <div id="staff"><NavPageTabs page="staff" active="staff" /></div>
  </>,
);
async function choose(value: 'all' | 'assigned') {
  await click('Edit');
  const select = document.querySelector('select')!;
  await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('Save');
}
const SHOWN = [['Members', 'Assigned Staff'], ['Staff', 'Assigned Members']];
const both = () => [tabs('members'), tabs('staff')];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', api);
  [access, role, gymsStatus, flags] = ['all', 'admin', 200, {}];
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Only their Members', () => {
  it('shows both tabs once saved, and All Members hides them again', async () => {
    await openStrips();
    expect(both()).toEqual([[], []]);
    await choose('assigned');
    expect(both()).toEqual(SHOWN);
    await choose('all');
    expect(both()).toEqual([[], []]);
  });

  it('shows them even when the gyms cannot be read again after the save', async () => {
    await openStrips();
    gymsStatus = 429;
    await choose('assigned');
    expect(both()).toEqual(SHOWN);
  });

  it('shows them in a window that was open when someone else changed the setting', async () => {
    await openStrips();
    access = 'assigned';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(both()).toEqual(SHOWN);
    // Coming back while the API does not answer keeps what is known, and reports nothing.
    gymsStatus = 500;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(both()).toEqual(SHOWN);
    expect(document.body.textContent).not.toContain('Failed to load gyms');
  });

  it.each(['front_desk', 'trainer_performance', 'nutritionist'])('shows them to a %s', async (as) => {
    [access, role] = ['assigned', as];
    await openStrips();
    expect(both()).toEqual(SHOWN);
  });

  it('follows each tab’s own feature flag', async () => {
    access = 'assigned';
    flags = { 'membership.members.assigned_staff': false, 'organization.staff.assigned_members': true };
    await openStrips();
    expect(both()).toEqual([[], SHOWN[1]]);
  });
});

describe('an open tab lists who its endpoint answers', () => {
  it.each([['members', '/en/members?member=1', '/en/staff?staff=2'], ['staff', '/en/staff?staff=2', '/en/members?member=1']] as const)('%s', async (page, row, related) => {
    access = 'assigned';
    await open(<AssignmentsView page={page} />);
    const links = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining([row, related]));
    expect(document.body.textContent).toContain('Permanent');
  });
});

describe('the cards', () => {
  const links = () => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  const card = () => document.querySelector('[data-testid=staff-assigned-members]');

  it('a staff card names their Members while Only their Members is selected', async () => {
    access = 'assigned';
    await open(<StaffAssignedMembers staffId={2} labelStyle={{}} />);
    expect(card()!.textContent).toContain('Assigned Members');
    expect(links()).toEqual(['/en/members?member=1']);
    expect(document.body.textContent).toContain('Permanent');
  });

  it.each([['with All Members', 'all', 2, 'admin'], ['for someone nobody can be assigned to', 'assigned', 9, 'admin'],
    ['to a role without Members', 'assigned', 2, 'accountant']] as const)('shows nothing %s', async (_, setting, staffId, as) => {
    [access, role] = [setting, as];
    await open(<StaffAssignedMembers staffId={staffId} labelStyle={{}} />);
    expect(card()).toBeNull();
  });

  it('an open Member card has the Assigned Staff tab, with who is assigned, and none with All Members', async () => {
    access = 'assigned';
    search = 'member=1&tab=assigned_staff';
    await open(<MembersPage />);
    const strip = () => [...document.querySelectorAll('[role=tablist][aria-label*=Alba] [role=tab]')].map((el) => el.textContent);
    expect(strip().slice(0, 4)).toEqual(['Profile', 'Family', 'Assigned Staff', 'Products']);
    expect(document.querySelector('[data-testid=member-assigned-staff]')!.textContent).toContain('Ana Coach');
    access = 'all';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(strip().slice(0, 3)).toEqual(['Profile', 'Family', 'Products']);
  });

  it('a Member card links each assigned person to their staff card', async () => {
    await open(<MemberAssignedStaff memberId={1} canWrite stored={[]} onSaved={() => {}} />);
    expect(links()).toEqual(['/en/staff?staff=2']);
  });
});
