import { conflictChoiceBody } from '@/lib/activePlanConflict';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// Structural test for #634 — the Member's Membership experience as
// independent sections.
//
// #931 removed the PROMOTIONS section: a Promotion applies to a Membership Plan
// or a Product, never to a Member. What is left of §13 is three siblings,
// and member-promotions-removed.test.ts is what pins the removal down.
//
// This repo has no component-test infra for apps/admin (see
// docs/architecture.md's TL;DR), so — like assign-plan-inline.test.ts (#628)
// and member-billing-simulation.test.ts (#629) — this pins down what the ticket
// settled by scanning the source and the locale files:
//   - MEMBERSHIP PLANS / ADDITIONAL SERVICES / BILLING SIMULATION are three
//     siblings, none nested inside a Membership Plan card (§13);
//   - adding a plan is additive and never supersedes another (§14);
//   - only Active + Public plans are offered (§2), picked with radio buttons;
//   - everything is inline — no CrudModal, no modal, no wizard (§15);
//   - a change in any configuration section re-runs the simulation (§12).

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const MEMBERS_DIR = join(__dirname, '..', 'app', '[locale]', 'members');
const LOCALE_CODES = ['en', 'es', 'ca'] as const;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function read(file: string): string {
  return stripComments(readFileSync(join(MEMBERS_DIR, file), 'utf-8'));
}

const expandedRowSrc = read('MemberExpandedRow.tsx');
const plansSrc = read('MemberMembershipPlans.tsx');
const inFlightSrc = read('ProductSetsInFlight.tsx');

const SECTION_KEYS = [
  'section_membership_plan',
  'section_additional_services',
];

const PLAN_KEYS = [
  'no_active_membership_plans',
  'membership_plans_history',
  'add_membership_plan',
  'add_membership_plan_title',
  'add_membership_plan_submit',
  'add_membership_plan_loading',
  'add_membership_plan_none',
  'add_membership_plan_error_no_plan',
];

describe('Member Membership sections (#634)', () => {
  it('renders the sections as siblings, in the ticket\'s order', () => {
    const order = SECTION_KEYS.map((key) => expandedRowSrc.indexOf(`t('members.${key}')`));
    expect(order.every((i) => i > -1), 'every section label is rendered').toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('feeds the two configuration sections from one Member-level read', () => {
    expect(expandedRowSrc).toContain('/user-memberships/member/${memberId}/configuration');
    expect(expandedRowSrc).toContain('<MemberMembershipPlans');
    expect(expandedRowSrc).not.toContain('MemberAdditionalServices');
    expect(expandedRowSrc).not.toContain('MemberBillingSimulation');
  });

  it('never nests Additional Services or the Simulation in a plan card (§13)', () => {
    for (const src of [plansSrc]) {
      expect(src).not.toContain('AdditionalPeriodicServices');
      expect(src).not.toContain('MemberBillingSimulation');
    }
  });

  it('adds a Membership Plan through the Plans page\'s own Assign Plan to Member editor (#1659)', () => {
    // One workflow, two entry points: the same shared editor, this Member preselected.
    expect(plansSrc).toContain('<AssignPlanToMembersEditor');
    expect(plansSrc).toContain('initialMember=');
    expect(plansSrc).toContain('planOptions=');
    expect(plansSrc).not.toContain('/product-sets');
    expect(plansSrc).not.toContain('assign-new-plan`,\n        method: \'POST\',\n        body: JSON.stringify({\n          member_ids');
    expect(plansSrc).not.toMatch(/apiFetch\('\/user-memberships',\s*\{\s*method: 'POST'/);
  });

  it('never sends `confirm` for a plan that is only being added (the server owns the one-plan rule)', () => {
    expect(plansSrc).not.toContain('confirm: true');
  });

  it('only ever adds: the shared editor sends Add from its first request and draws no Replace (#4704)', () => {
    expect(plansSrc).toMatch(/<AssignPlanToMembersEditor\s+addOnly\s/);
    const editor = readFileSync(join(__dirname, '..', 'app', '[locale]', 'plans', 'AssignPlanToMembersEditor.tsx'), 'utf-8');
    expect(editor).toContain("confirmReplacement: ConflictChoice = addOnly ? 'add' : false");
    expect(editor).toMatch(/\{!addOnly && \(\s*<ReplacePlanDialog/);
    expect(conflictChoiceBody('add')).toEqual({ on_conflict: 'add' });
    // The Plans page keeps its own choice.
    const plansPage = readFileSync(join(__dirname, '..', 'app', '[locale]', 'plans', 'page.tsx'), 'utf-8');
    expect(plansPage).not.toContain('addOnly');
  });

  it('lists the in-flight versions in the Summary, with no payment action on an awaiting-payment row (#3307 stage 4)', () => {
    const rowSrc = read('MemberExpandedRow.tsx');
    expect(rowSrc).toContain('<ProductSetsInFlight');
    expect(rowSrc).toContain('productSets={configuration.product_sets}');
    // The owner removed Get payment link and Record cash payment from this row.
    expect(inFlightSrc).not.toContain('/record-payment');
    expect(inFlightSrc).not.toContain('/save-and-pay');
    // It shows the server's 24-hour countdown and opens the purchase's detail instead.
    expect(inFlightSrc).toContain('ps.payment_expires_in_seconds');
    expect(inFlightSrc).toContain('<SummaryPurchaseDetail ');
    // #3307 stage 6 — the detail is always shown: no Show/Hide details toggle on this row.
    expect(inFlightSrc).not.toContain('SummaryPurchaseDetailToggle');
    expect(inFlightSrc).not.toContain('openId');
    // The screen never decides whether a payment is owed or what to confirm.
    expect(inFlightSrc).not.toContain('confirm');
  });

  it('opens the paid cart\'s detail from the row itself, with no separate buttons (#3509)', () => {
    const src = stripComments(read('SubmittedCartSummary.tsx'));
    // The two header buttons are gone: the Billing Event link lives in the expanded detail only.
    expect(src).not.toContain('action_view_billing_event');
    expect(src).not.toContain('SummaryPurchaseDetailToggle');
    expect(src).not.toContain('/payments/billing-events');
    // The header is the toggle, operable from the keyboard, with its expanded state exposed.
    expect(src).toContain('role="button"');
    expect(src).toContain('tabIndex={0}');
    expect(src).toContain('aria-expanded={open}');
    expect(src).toContain('onKeyDown={onKeyDown}');
    // The detail renders outside the clickable header, so its links never toggle the row.
    const header = src.slice(src.indexOf('role="button"'), src.indexOf('{open && ('));
    expect(header).not.toContain('<SummaryPurchaseDetail ');
    expect(src).toContain('<SummaryPurchaseDetail ');
  });

  it('commits through the server\'s own answer — activate, then save-and-pay on payment_required', () => {
    const lib = stripComments(readFileSync(join(__dirname, '..', 'lib', 'productSetCommit.ts'), 'utf-8'));
    expect(lib).toContain('/product-sets/${id}/activate');
    expect(lib).toContain("PAYMENT_REQUIRED = 'payment_required'");
    expect(lib).toContain('/product-sets/${id}/save-and-pay');
    expect(lib).not.toContain('confirm');
  });

  it('offers Active + Public plans and Draft plans (shown, not selectable) in the add picker (#1659)', () => {
    expect(plansSrc).toContain("apiFetch<(AssignablePlan & { enrollment_status?: string })[]>('/membership-plans')");
    expect(plansSrc).toContain("p.lifecycle_status === 'draft'");
    // #2125: a Member may hold the same plan twice, so a held plan is not filtered out of the picker.
    expect(plansSrc).not.toContain('activePlanIds');
  });

  it('shows every active plan, not just the newest (§1/§6)', () => {
    expect(plansSrc).toContain('plans.filter((p) => p.is_live)');
    expect(plansSrc).toContain('live.map(');
  });

  it('re-reads the configuration whenever a section changes (§12)', () => {
    expect(plansSrc).toContain('onChanged');
  });

  it('introduces no modal anywhere in the four sections (§15)', () => {
    // #1460: the shared Assign Plan to Member workflow is inline too.
    for (const src of [plansSrc]) {
      expect(src).not.toContain('CrudModal');
      expect(src).not.toMatch(/<\w*Modal[\s/>]/);
    }
  });

  it('never recomputes money in the frontend', () => {
    // Every amount rendered by these sections comes from the server.
    for (const src of [plansSrc]) {
      expect(src).not.toMatch(/\*\s*quantity|regular_price\s*[-*]/);
    }
  });

  it('defines every new key in all locales', () => {
    for (const code of LOCALE_CODES) {
      const messages = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
      for (const key of [...SECTION_KEYS, ...PLAN_KEYS]) {
        expect(messages.members?.[key], `${code}.json is missing members.${key}`).toBeTruthy();
      }
    }
  });
});
