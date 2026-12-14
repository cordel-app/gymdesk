// #1367/#1754 — Home dashboard: quick actions, task ordering/visibility, destinations,
// nav entry and locale coverage.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_HOME_CARD_ORDER } from '@/lib/homeCardOrder';
import { navigationGroups, filterNavGroups } from '@/config/navigationGroups';
import { nextHalfHour, quickActionHref, startClassHref, editClassHref, canStartClass, taskHref, orderedTasks, memberHref, pendingBillingEventsText, pendingEventHref, TASK_ORDER, TASK_ACTION_KEY, withoutWelcomedMember } from '@/lib/homeDashboard';

const LOCALES = ['en', 'es', 'ca'].map((l) => JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${l}.json`), 'utf-8')));

describe('nextHalfHour', () => {
  const at = (h: number, m: number, sec = 0) => new Date(2026, 9, 17, h, m, sec);
  it('picks the next HH:00/HH:30 strictly in the future', () => {
    expect(nextHalfHour(at(10, 10))).toEqual(at(10, 30));
    expect(nextHalfHour(at(10, 30))).toEqual(at(11, 0));
    expect(nextHalfHour(at(10, 45))).toEqual(at(11, 0));
    expect(nextHalfHour(at(10, 0))).toEqual(at(10, 30));
    expect(nextHalfHour(at(10, 30, 5))).toEqual(at(11, 0));
    expect(nextHalfHour(at(10, 29, 59))).toEqual(at(10, 30));
  });
  it('rolls into the next day', () => {
    expect(nextHalfHour(at(23, 45))).toEqual(new Date(2026, 9, 18, 0, 0));
  });
});

describe('quick actions', () => {
  it('lead to the existing screens with the view state they need', () => {
    expect(quickActionHref('add_member', 'en')).toBe('/en/members?add=1');
    expect(quickActionHref('manage_member', 'es')).toBe('/es/members');
    expect(quickActionHref('new_class', 'ca')).toBe('/ca/calendar?new=1');
    expect(quickActionHref('review_payments', 'en')).toBe('/en/payments/billing-events?status=failed');
  });
  it('Start opens that class and only a scheduled one', () => {
    expect(startClassHref(42, 'en')).toBe('/en/calendar?session=42');
    expect(editClassHref(42, 'en')).toBe('/en/calendar?session=42&edit=1');
    expect(canStartClass('scheduled')).toBe(true);
    for (const s of ['cancelled', 'completed', 'draft']) expect(canStartClass(s)).toBe(false);
  });
});

describe('tasks', () => {
  it('are listed A–F and zero-count ones are hidden', () => {
    const out = orderedTasks([
      { key: 'payments_with_issues', count: 1 },
      { key: 'events_without_trainer', count: 0 },
      { key: 'events_without_space', count: 3 },
    ]);
    expect(out.map((t) => t.key)).toEqual(['events_without_space', 'payments_with_issues']);
    expect(orderedTasks([])).toEqual([]);
  });
  it('lead to the existing management screens', () => {
    expect(taskHref('welcome_new_members', 'en')).toBe('/en/members?welcomed=false');
    expect(taskHref('access_to_review', 'en')).toBe('/en/members?access_rights=to_be_reviewed');
    expect(taskHref('payments_with_issues', 'es')).toBe('/es/payments/billing-events?status=failed');
    expect(taskHref('events_without_space', 'ca')).toBe('/ca/calendar');
    expect(memberHref(7, 'en')).toBe('/en/members?member=7&tab=products_services');
  });
  it('opens a pending Billing Event on the member\'s Payments tab (#3569)', () => {
    expect(pendingEventHref(7, 42, 'es')).toBe('/es/members?member=7&tab=payments&billing_event=42');
  });
});

describe('navigation', () => {
  it('Home is the first sidebar entry for every role and flags do not hide it', () => {
    expect(navigationGroups[0].id).toBe('home');
    expect(navigationGroups[0].items[0].href).toBe('/{{locale}}/home');
    // #1453: Home is one page — its header links to it, no submenu.
    expect(navigationGroups[0].directLink).toBe(true);
    expect(navigationGroups[0].items).toHaveLength(1);
    for (const role of ['admin', 'front_desk', 'accountant', 'trainer_performance', 'nutritionist'] as const) {
      expect(filterNavGroups(navigationGroups, role, {})[0].id).toBe('home');
    }
  });
});

describe('locales', () => {
  it('cover the nav entry, the Welcomed field and every task/key in en, es and ca', () => {
    const enHome = Object.keys(LOCALES[0].home).sort();
    for (const l of LOCALES) {
      expect(l.nav.home).toBeTruthy();
      expect(l.nav.groups.home).toBeTruthy();
      expect(Object.keys(l.home).sort()).toEqual(enHome);
      for (const k of TASK_ORDER) expect(l.home[`task_${k}`], k).toBeTruthy();
      for (const a of Object.values(TASK_ACTION_KEY)) expect(l.home[a]).toBeTruthy();
      for (const k of ['label_welcomed', 'welcomed_yes', 'welcomed_no', 'filter_welcomed', 'all_welcomed']) expect(l.members[k], k).toBeTruthy();
    }
    expect(LOCALES[1].nav.home).toBe('Inicio');
    expect(LOCALES[2].nav.home).toBe('Inici');
  });
});

describe('Home visual refinement (#1367)', () => {
  const page = readFileSync(join(__dirname, '..', 'app', '[locale]', 'home', 'page.tsx'), 'utf-8');
  const parts = readFileSync(join(__dirname, '..', 'components', 'home', 'HomeParts.tsx'), 'utf-8');
  it('shows the Theme motivational sentence in the header, and nothing when unset', () => {
    expect(page).toContain('?.motivationalSentence');
    expect(parts).toContain('data-testid="home-motivation"');
    expect(parts).toMatch(/const quote = sentence\?\.trim\(\);\s*return[\s\S]*\{quote && \(/);
  });
  it('keeps every section and test hook of the functional dashboard', () => {
    for (const id of ['home-pending-payments', 'home-quick-actions', 'home-all-clear', 'home-task-count', 'home-class-', 'home-pending-']) {
      expect(page + parts).toContain(id);
    }
  });
});

// #1877 — Today's classes actions and the swapped Quick actions / pending payments.
describe('Home class actions (#1877)', () => {
  const KEYS = ['class_celebrate', 'class_cancel', 'class_attendees', 'celebrate_title', 'celebrate_complete', 'attendees_title', 'attendees_empty', 'cancel_confirm', 'cancel_reason'];
  it('every locale carries the new copy', () => {
    for (const l of LOCALES) for (const k of KEYS) expect(l.home[k], k).toBeTruthy();
  });
  it('Quick actions now precede the pending payments panel', () => {
    const src = readFileSync(join(__dirname, '..', 'app', '[locale]', 'home', 'page.tsx'), 'utf-8');
    expect(src.indexOf('home-quick-actions')).toBeGreaterThan(-1);
    // #4279: the cards render in the (user-ordered) grid after Quick actions,
    // and by default pending payments follows the tasks.
    const body = src.slice(src.indexOf('  return (\n    <div style={{ padding: 24 }}>'));
    expect(body.indexOf('home-quick-actions')).toBeLessThan(body.indexOf('home-cards'));
    expect(DEFAULT_HOME_CARD_ORDER.indexOf('pending_payments')).toBeGreaterThan(DEFAULT_HOME_CARD_ORDER.indexOf('tasks'));
  });
  it('actions are icon buttons with accessible labels', () => {
    const src = readFileSync(join(__dirname, '..', 'app', '[locale]', 'home', 'page.tsx'), 'utf-8');
    for (const k of ['start', 'calendar', 'attendees', 'cancel']) expect(src).toContain(`home-class-${k}-`);
    // #3096: Celebrate is replaced by the calendar icon, which opens the event in edit mode.
    expect(src).not.toContain("t('class_celebrate')");
    expect(src).toContain('editClassHref(k.id, locale)');
  });
});

describe('withoutWelcomedMember (#3800)', () => {
  const tasks = [
    { key: 'welcome_new_members' as const, count: 3, samples: [{ id: 1, name: 'Ana' }, { id: 2, name: 'Bea' }] },
    { key: 'access_to_review' as const, count: 1, samples: [{ id: 1, name: 'Ana' }] },
  ];
  it('drops the member from the welcome task and lowers its count', () => {
    const next = withoutWelcomedMember(tasks, 1);
    expect(next[0]).toEqual({ key: 'welcome_new_members', count: 2, samples: [{ id: 2, name: 'Bea' }] });
    expect(next[1]).toBe(tasks[1]);
  });
  it('leaves the tasks alone for a member the task does not list', () => {
    expect(withoutWelcomedMember(tasks, 9)).toEqual(tasks);
  });
  it('drops the task from the ordered list once its count reaches zero', () => {
    const one = [{ key: 'welcome_new_members' as const, count: 1, samples: [{ id: 5, name: 'Eva' }] }];
    expect(orderedTasks(withoutWelcomedMember(one, 5))).toEqual([]);
  });
  it('has the Ignore dialog copy in every locale', () => {
    for (const l of LOCALES) {
      for (const k of ['action_ignore', 'ignore_welcome_title', 'ignore_welcome_message', 'ignore_welcome_confirm', 'ignore_welcome_cancel', 'ignore_welcome_error']) {
        expect(typeof l.home[k]).toBe("string");
      }
    }
  });
});

describe('#4375 billing events requiring attention card text', () => {
  it('shows only the empty-state line when nothing needs attention', () => {
    expect(pendingBillingEventsText(0, 0)).toEqual({ subtitle: false, empty: true });
  });
  it('shows the subtitle and no empty-state line when events are listed', () => {
    expect(pendingBillingEventsText(3, 3)).toEqual({ subtitle: true, empty: false });
    expect(pendingBillingEventsText(25, 10)).toEqual({ subtitle: true, empty: false });
  });
  it('words the empty state once per locale: the subtitle has no zero branch of its own', () => {
    for (const l of LOCALES) {
      expect(l.home.pending_sub).not.toMatch(/=0/);
      expect(typeof l.home.pending_empty).toBe('string');
    }
  });
});
