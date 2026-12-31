// #1122 §7/§8 — **Past Membership Plans** in the Members App: which of a
// member's assignments are history, what each row reports, and how the app
// words it.
//
// Both halves are pure, which is why they are separate modules:
// `api/src/domain/memberPlanHistory.ts` owns the split and the wire shape,
// `apps/member/src/lib/memberPlans.ts` owns the keys and the formatting, and
// neither needs a database, a server or a browser to assert.
//
// It lives in the **API** suite because CI runs `npm test` in `api/` only
// (#1009's reason, the same one `member-products.unit.test.ts` gives).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MEMBER_PLAN_HISTORY_LIMIT,
  isLiveMemberPlan,
  type MemberPlanHistoryRow,
  splitMemberPlanHistory,
  toMemberPastPlan,
  withCancelledPlanSets,
} from '../domain/memberPlanHistory';
import {
  mergePastEntries,
  pastEntryTypeKey,
  type MemberPastProduct,
  pastPlanEndedOn,
  pastPlanLineGroup,
  pastPlanLineMeta,
  pastPlanName,
  pastPlanStatusKey,
  type PastPlanLine,
} from '../../../apps/member/src/lib/memberPlans';
import { DEFAULT_GYM_FORMAT } from '../../../apps/member/src/lib/gymFormat';

const REPO = join(__dirname, '..', '..', '..');
const MEMBER = join(REPO, 'apps', 'member');
const LOCALES = ['en', 'es', 'ca'] as const;

function read(...parts: string[]): string {
  return readFileSync(join(...parts), 'utf-8');
}

function messages(code: string): any {
  return JSON.parse(read(MEMBER, 'locales', 'base', `${code}.json`));
}

function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function row(over: Partial<MemberPlanHistoryRow> = {}): MemberPlanHistoryRow {
  return {
    id: 1,
    membership_plan_id: 10,
    plan_name: 'Premium',
    status: 'cancelled',
    starts_at: '2026-01-01',
    ends_at: '2026-09-12',
    closed_at: null,
    ...over,
  };
}

describe('which plans are history', () => {
  it('is the tail of the one ordering, so the current plan is never listed twice', () => {
    const current = row({ id: 3, status: 'active', plan_name: 'Standard', ends_at: null });
    const { current: head, past } = splitMemberPlanHistory([current, row({ id: 2 }), row({ id: 1 })]);
    expect(head).toBe(current);
    expect(past.map((p) => p.id)).not.toContain(3);
    expect(past).toHaveLength(2);
  });

  it('keeps a plan that cancels on its end date live, under the Admin status (#2660)', () => {
    const rows = [
      row({ id: 6, status: 'expired', starts_at: '2026-01-01' }),
      row({ id: 7, status: 'cancelled', lifecycle_status: 'cancels_on_end_date', ends_at: '2099-01-31' }),
      row({ id: 8, status: 'cancelled', lifecycle_status: 'cancelled' }),
    ];
    const { current, past } = splitMemberPlanHistory(rows);
    expect(current?.id).toBe(7);
    expect(past.map((p) => p.id).sort()).toEqual([6, 8]);
    expect(toMemberPastPlan(rows[1]).lifecycle_status).toBe('cancels_on_end_date');
  });

  it('lists a second plan cancelling on its end date beside the live one (#2660)', () => {
    const rows = [
      row({ id: 5, status: 'active', ends_at: null }),
      row({ id: 4, status: 'cancelled', lifecycle_status: 'cancels_on_end_date', ends_at: '2099-01-31' }),
    ];
    const { also_live, past } = splitMemberPlanHistory(rows);
    expect(also_live.map((p) => p.id)).toEqual([4]);
    expect(past).toEqual([]);
  });

  it('keeps a second live plan out of the history (#2125)', () => {
    const rows = [
      row({ id: 5, status: 'active', ends_at: null }),
      row({ id: 4, status: 'paused', ends_at: null }),
      row({ id: 3 }),
    ];
    const { current, also_live, past } = splitMemberPlanHistory(rows);
    expect(current?.id).toBe(5);
    expect(also_live.map((p) => p.id)).toEqual([4]);
    expect(past.map((p) => p.id)).toEqual([3]);
  });

  it('lists the head too when no plan is live, so an ended plan reaches Past (#2777)', () => {
    const rows = [
      row({ id: 7, status: 'active_cancel_at_period_end', lifecycle_status: 'cancelled', starts_at: '2026-05-01' }),
      row({ id: 6, status: 'cancelled', starts_at: '2026-01-01' }),
    ];
    const { current, also_live, past } = splitMemberPlanHistory(rows);
    expect(current?.id).toBe(7);
    expect(also_live).toEqual([]);
    expect(past.map((p) => p.id)).toEqual([7, 6]);
  });

  it('keeps a plan whose cancellation is pending in the Draft live, never history (#2125 Q3, #3007)', () => {
    // `to_be_canceled` is a running status: it behaves as `active` until the
    // cancellation is committed at Save & Pay.
    const rows = [
      row({ id: 9, status: 'to_be_canceled', lifecycle_status: 'active', ends_at: null }),
      row({ id: 8, status: 'active', ends_at: null }),
      row({ id: 2 }),
    ];
    const { current, also_live, past } = splitMemberPlanHistory(rows);
    expect(current?.id).toBe(9);
    expect(also_live.map((p) => p.id)).toEqual([8]);
    expect(past.map((p) => p.id)).toEqual([2]);
    expect(isLiveMemberPlan({ status: 'to_be_canceled' })).toBe(true);
    expect(isLiveMemberPlan({ status: 'cancelled', lifecycle_status: 'cancelled' })).toBe(false);
  });

  it('forecasts the same live plans My Plans lists', () => {
    const src = read(join(REPO, 'api', 'src', 'api', 'me-billing-forecast.ts'));
    expect(src).toContain('rows.filter(isLiveMemberPlan)');
    expect(src).toMatch(/FIELD\(um\.status, 'active','to_be_canceled','paused'/);
  });

  it('answers nothing at all for a member with no assignment', () => {
    expect(splitMemberPlanHistory([])).toEqual({ current: null, also_live: [], past: [] });
  });

  it('leaves a member whose only plan is their current one with no history', () => {
    const { past } = splitMemberPlanHistory([row({ id: 7, status: 'active' })]);
    expect(past).toEqual([]);
  });

  it('orders the history by date, newest first — the ordering above groups by status', () => {
    // `MEMBER_CURRENT_ASSIGNMENT_ORDER` sorts `expired` ahead of `cancelled`
    // whatever the dates, which is right for picking a current plan and wrong
    // for reading a history.
    const { past } = splitMemberPlanHistory([
      row({ id: 9, status: 'active', starts_at: '2026-10-01' }),
      row({ id: 4, status: 'expired', starts_at: '2026-02-01' }),
      row({ id: 5, status: 'cancelled', starts_at: '2026-06-01' }),
    ]);
    expect(past.map((p) => p.id)).toEqual([5, 4]);
  });

  it('reads at most a declared number of rows, written into the statement', () => {
    expect(MEMBER_PLAN_HISTORY_LIMIT).toBeGreaterThan(0);
    const me = read(join(REPO, 'api', 'src', 'api', 'me.ts'));
    // #1113's rule: `db.query` is a prepared statement and MySQL refuses a
    // bound `LIMIT ?`, so the constant is written into the statement. (The
    // repo-wide gate is `bound-limit-placeholder.unit.test.ts`.)
    expect(me).toContain(`LIMIT \${MEMBER_PLAN_HISTORY_LIMIT}`);
  });

  it('excludes a Draft through the same two halves the current plan does', () => {
    // #1108 Q2 — one query, so a Draft reaches neither the card nor the history.
    const me = read(join(REPO, 'api', 'src', 'api', 'me.ts'));
    expect(me).toContain('MEMBER_CURRENT_ASSIGNMENT_FILTER');
    expect(me).toContain('MEMBER_CURRENT_ASSIGNMENT_ORDER');
  });
});

describe('what a past plan reports', () => {
  it('ends on its own end date', () => {
    expect(toMemberPastPlan(row()).ended_on).toBe('2026-09-12');
  });

  it('falls back to when it was closed, and never to when it started', () => {
    expect(toMemberPastPlan(row({ ends_at: null, closed_at: '2026-08-03 11:04:00' })).ended_on)
      .toBe('2026-08-03');
    expect(toMemberPastPlan(row({ ends_at: null, closed_at: null })).ended_on).toBeNull();
  });

  it('reports dates as bare days, including a DATETIME and a Date object', () => {
    const plan = toMemberPastPlan(row({ starts_at: new Date('2026-01-01T00:00:00Z') }));
    expect(plan.starts_at).toBe('2026-01-01');
  });

  it('carries no money and no action — a history is not an active plan', () => {
    expect(Object.keys(toMemberPastPlan(row())).sort()).toEqual(
      ['ended_on', 'id', 'lifecycle_status', 'membership_plan_id', 'plan_name', 'starts_at', 'status'],
    );
  });
});

describe('how the Members App words one', () => {
  const plan = { id: 1, membership_plan_id: 10, plan_name: 'Premium', status: 'cancelled', starts_at: '2026-01-01', ended_on: '2026-09-12' };

  it('names the status through the membership.status map both halves already share', () => {
    expect(pastPlanStatusKey(plan)).toBe('membership.status.cancelled');
    for (const code of LOCALES) {
      expect(messages(code).membership.status.cancelled).toBeTruthy();
    }
  });

  it('shows a dash for a plan whose Membership Plan has since been deleted', () => {
    expect(pastPlanName({ ...plan, plan_name: null })).toBe('—');
  });

  it('formats the end date in the member\'s own locale, and answers null for none', () => {
    expect(pastPlanEndedOn(plan, DEFAULT_GYM_FORMAT)).toContain('2026');
    expect(pastPlanEndedOn({ ...plan, ended_on: null }, DEFAULT_GYM_FORMAT)).toBeNull();
  });

  it('declares its two keys in every locale', () => {
    for (const code of LOCALES) {
      const membership = messages(code).membership;
      expect(membership.past_plans_heading).toBeTruthy();
      expect(membership.past_plans_count).toContain('plural');
    }
  });

  it('resolves no t() and spells no colour in either half', () => {
    const lib = withoutComments(read(MEMBER, 'src', 'lib', 'memberPlans.ts'));
    const card = withoutComments(read(MEMBER, 'src', 'components', 'PastPlansAndProductsCard.tsx'));
    for (const source of [lib, card]) {
      expect(source).not.toMatch(/\bt\(/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(source).not.toMatch(/rgba?\(/);
    }
  });

  it('wears the app\'s one collapsible card rather than a second one', () => {
    // #1115/#1123 — a second expand affordance in this app is what promoting
    // the chrome out of the Payments card removed.
    // Since #2740 Payments is a tab of its own and wears no outer card at all,
    // so it must not grow a collapsible card of its own either.
    const card = read(MEMBER, 'src', 'components', 'PastPlansAndProductsCard.tsx');
    const payments = withoutComments(read(MEMBER, 'src', 'components', 'MemberPaymentsCard.tsx'));
    expect(card).toContain('MemberCollapsibleCard');
    expect(payments).not.toMatch(/CollapsibleCard/);
  });

  it('#3293 — draws each past plan with My Plans\' own plan card, with no picture and no action', () => {
    const card = withoutComments(read(MEMBER, 'src', 'components', 'PastPlansAndProductsCard.tsx'));
    expect(card).toContain('<MemberPlanCard');
    const page = withoutComments(read(MEMBER, 'src', 'app', '[locale]', 'membership', 'page.tsx'));
    const fn = page.slice(page.indexOf('function pastPlanCardItem'), page.indexOf('function renderPastPlans'));
    expect(fn).toContain('imageUrl: null');
    expect(fn).not.toMatch(/\baction:/);
    // One item-group renderer for active and past plans, never a second one.
    expect(fn).toContain('renderPlanLineGroups(');
    expect(page.match(/data-plan-lines/g)).toHaveLength(1);
  });

  it('does not decide for itself which plans are past', () => {
    // The server splits them off the one ordering; a client-side status filter
    // is how a plan comes to be named in the card above and listed under it.
    const page = withoutComments(read(MEMBER, 'src', 'app', '[locale]', 'membership', 'page.tsx'));
    expect(page).toContain('past_memberships');
    expect(page).not.toMatch(/filter\(\s*\(?\w+\)?\s*=>\s*\w+\.status === 'cancelled'/);
  });
});

describe('#2747 stage 2 — a plan cancelled while awaiting payment, never assigned', () => {
  const set = { id: 7, plan_snapshot_id: 21, membership_plan_id: 3, plan_name: 'Gold', starts_at: '2026-11-10', cancelled_at: new Date('2026-11-12T09:00:00Z') };

  it('reads as a cancelled past plan that ended the day it was cancelled, keyed as a Product Set', () => {
    const [row] = withCancelledPlanSets([], [set]);
    expect(row).toEqual({
      id: 7, product_set_id: 7, plan_snapshot_id: 21, membership_plan_id: 3, plan_name: 'Gold',
      status: 'cancelled', lifecycle_status: 'cancelled', starts_at: '2026-11-10', ended_on: '2026-11-12',
    });
    expect(pastPlanStatusKey(row)).toBe('membership.status.cancelled');
  });

  it('is folded into the assignment history newest first, and leaves it untouched when there is none', () => {
    const older = toMemberPastPlan({ id: 1, membership_plan_id: 2, plan_name: 'Old', status: 'cancelled', starts_at: '2025-01-01', ends_at: '2025-06-01', closed_at: null });
    const newer = toMemberPastPlan({ id: 2, membership_plan_id: 2, plan_name: 'New', status: 'expired', starts_at: '2026-12-01', ends_at: null, closed_at: null });
    expect(withCancelledPlanSets([newer, older], []).map((r) => r.plan_name)).toEqual(['New', 'Old']);
    expect(withCancelledPlanSets([newer, older], [set]).map((r) => r.plan_name)).toEqual(['New', 'Gold', 'Old']);
  });
});

describe('#3293 — a past plan\'s items read as an active plan\'s', () => {
  const line = (over: Partial<PastPlanLine>): PastPlanLine => ({
    category: 'oneoff', product_name: 'Towel', product_type: 'merchandise', billing_frequency: 'once',
    session_frequency: null, quantity: 2, mandatory: true, action: 'no_benefit', value: null,
    direct_adjustment_action: null, direct_adjustment_value: null, ...over,
  });

  it('groups a line by its frequency, as My Plans does', () => {
    expect(pastPlanLineGroup(line({}))).toBe('onetime');
    expect(pastPlanLineGroup(line({ category: 'periodical', billing_frequency: 'month' }))).toBe('recurring');
    expect(pastPlanLineGroup(line({ billing_frequency: null }))).toBe('onetime');
  });

  it('words quantity and frequency only — no Mandatory chip, no type, no price', () => {
    expect(pastPlanLineMeta(line({ billing_frequency: 'month' }))).toEqual([
      { key: 'membership.plan_line_quantity', values: { quantity: 2 } },
      { key: 'membership.frequency.month' },
    ]);
    expect(pastPlanLineMeta(line({ billing_frequency: null }))).toEqual([
      { key: 'membership.plan_line_quantity', values: { quantity: 2 } },
    ]);
  });
});

describe('#3539 — Past Plans and Products', () => {
  const plan = (id: number, ended_on: string | null) => ({
    id, membership_plan_id: 10, plan_name: `Plan ${id}`, status: 'cancelled', starts_at: '2026-01-01', ended_on,
  });
  const product = (id: string, end_date: string): MemberPastProduct => ({
    id, product_name: `Product ${id}`, status: 'cancelled', start_date: '2026-02-01', end_date, source: 'one_time',
  });

  it('lists plans and Products together, the most recently ended first, each typed by its own list', () => {
    const entries = mergePastEntries(
      [plan(1, '2026-09-12'), plan(2, null), plan(3, '2026-05-01')],
      [product('one_time-7', '2026-10-01'), product('recurring-8', '2026-05-01')],
    );
    expect(entries.map((e) => e.key)).toEqual([
      'product-one_time-7', 'plan-1', 'plan-3', 'product-recurring-8', 'plan-2',
    ]);
    expect(entries.map(pastEntryTypeKey)).toEqual([
      'membership.past_entry_type_product', 'membership.past_entry_type_plan', 'membership.past_entry_type_plan',
      'membership.past_entry_type_product', 'membership.past_entry_type_plan',
    ]);
  });

  it('keys a plan cancelled while awaiting payment by its Product Set, never colliding with an assignment', () => {
    const [entry] = mergePastEntries([{ ...plan(5, '2026-09-01'), product_set_id: 5 }], []);
    expect(entry.key).toBe('plan-ps-5');
  });

  it('declares the heading, the count and both type labels in every locale', () => {
    for (const code of LOCALES) {
      const membership = messages(code).membership;
      expect(membership.past_entry_type_plan).toBeTruthy();
      expect(membership.past_entry_type_product).toBeTruthy();
      expect(membership.past_plans_count).toContain('plural');
    }
    expect(messages('en').membership.past_plans_heading).toBe('Past Plans and Products');
  });

  it('draws the entries as one flat list inside the one card: no nested card per row', () => {
    const card = withoutComments(read(MEMBER, 'src', 'components', 'PastPlansAndProductsCard.tsx'));
    expect(card).toContain('flat: true');
    expect(card).not.toContain('sectionCardStyle');
    const planCard = withoutComments(read(MEMBER, 'src', 'components', 'MemberPlanCatalogue.tsx'));
    expect(planCard).toMatch(/item\.flat \? styles\.flatRow : styles\.card/);
    const flatRow = planCard.slice(planCard.indexOf('flatRow:'), planCard.indexOf('flatDetails:'));
    expect(flatRow).not.toMatch(/sectionCardStyle|borderRadius|boxShadow|border:/);
  });

  it('reads the Products from the server, never filtering the current list itself', () => {
    const page = withoutComments(read(MEMBER, 'src', 'app', '[locale]', 'membership', 'page.tsx'));
    expect(page).toContain('past_items');
    expect(page).toContain('mergePastEntries(pastPlans, pastProducts)');
  });
});
