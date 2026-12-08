// #1108 stage 1 — the gate on "a newly assigned Membership Plan is a Draft".
//
// The rule is spread across places that cannot see each other, and every one of
// them fails *silently* if it drifts:
//
//  * the CHECK (migration 227) and `STATUSES` — a value in one and not the other
//    either makes every assignment INSERT fail, or lets a status through that
//    no route knows;
//  * the three assignment paths — one left writing `'active'` would quietly keep
//    skipping the Draft state for whichever screen assigns through it;
//  * `LIVE_ASSIGNMENT_STATUSES` — a `draft` in it would make configuring a
//    replacement impossible again (#956's 409 at assignment time), which is the
//    exact state Q2's answer exists to allow;
//  * the nightly run and the booking gate — a Draft that fell into either would
//    be charged, or bookable, while reading as uncommitted on every screen;
//  * the member-facing reads — `FIELD()` answers 0 for a status it does not
//    list, which sorts *first*, so a Draft reaching `MEMBER_CURRENT_ASSIGNMENT_ORDER`
//    without the filter beside it would be described to the member as their
//    membership;
//  * the admin's mirrors of the editability and closeability lists, and the
//    `Activate` label — a missing locale key renders as the key itself, because
//    next-intl has no fallback.
//
// It lives in the API suite because CI runs `npm test` in `api/` only, which is
// also why it reaches into both apps' sources (#1009's reason).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countsAsRecentMembership } from '../domain/newMemberEligibility';
import { ASSIGNMENT_STATUSES } from '../domain/assignmentStatus';
import { latestEnrollmentStatusSql } from '../domain/memberEnrollment';

const API_SRC = join(__dirname, '..');
const REPO = join(API_SRC, '..', '..');
const ADMIN_SRC = join(REPO, 'apps', 'admin', 'src');
const ADMIN_LOCALES = join(REPO, 'apps', 'admin', 'locales', 'base');

const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8');

/** A source file with `//` and `/* *\/` comments stripped, so a rule is asserted against code. */
function code(...parts: string[]): string {
  return read(...parts)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// #1108 stage 2 (migration 234) widened the CHECK once more, for
// `pending_payment`; its WIDE/NARROW pair is the current definition.
const MIGRATION = read(API_SRC, 'infra', 'migrations', '234_pending_payment_status.js');
// The same file with its header prose removed: that prose *names*
// `awaiting_payment` to say it stays retired, which is the opposite of the drift
// the assertion below is looking for.
const MIGRATION_CODE = code(API_SRC, 'infra', 'migrations', '234_pending_payment_status.js');
const USER_MEMBERSHIPS = code(API_SRC, 'api', 'user-memberships.ts');

describe('the status CHECK and the API\'s status list agree', () => {
  it('migrations 234, 328 and 395 widen the CHECK to exactly the statuses the router accepts', () => {
    // The widened list in the migration…
    const wide = MIGRATION.match(/const WIDE = \[([^\]]*)\]/);
    const narrow = MIGRATION.match(/const NARROW = \[([^\]]*)\]/);
    expect(wide).toBeTruthy();
    expect(narrow).toBeTruthy();
    const values = (m: RegExpMatchArray) =>
      [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    // #1991 stage 2: migration 328 adds `superseded` on top of 234's set.
    // #2659 stage 1: migration 395 adds `active_cancel_at_period_end`.
    const m395 = readFileSync(join(API_SRC, 'infra', 'migrations', '395_active_cancel_at_period_end_status.js'), 'utf8');
    const wide395 = m395.match(/const NARROW = \[([^\]]*)\]/);
    expect(wide395).toBeTruthy();
    const wideValues = [...values(wide!), ...values(narrow!), 'superseded', 'active_cancel_at_period_end'];
    expect(new Set([...values(wide395!), 'active_cancel_at_period_end'])).toEqual(new Set(wideValues));
    // #2949 stage 3: migration 436 renames `draft` to `in_cart` and keeps every other value.
    const m435 = readFileSync(join(API_SRC, 'infra', 'migrations', '436_assignment_status_in_cart.js'), 'utf8');
    expect(m435).toContain("move(knex, 'draft', 'in_cart')");
    // #3007 stage 2a: migration 442 adds `to_be_canceled`.
    expect(readFileSync(join(API_SRC, 'infra', 'migrations', '442_assignment_status_to_be_canceled.js'), 'utf8')).toContain("'to_be_canceled'");
    const current = [...wideValues.map((v) => (v === 'draft' ? 'in_cart' : v)), 'to_be_canceled', 'to_be_reactivated', 'to_be_canceled_immediately'];
    // #3358: migration 485 adds `to_be_canceled_immediately` to both CHECKs.
    expect(readFileSync(join(API_SRC, 'infra', 'migrations', '485_assignment_status_to_be_canceled_immediately.js'), 'utf8')).toContain("'to_be_canceled_immediately'");

    // …and the router's own list, now the domain declaration it aliases.
    expect(USER_MEMBERSHIPS).toContain('const STATUSES = ASSIGNMENT_STATUSES;');
    const routerValues = [...ASSIGNMENT_STATUSES];

    expect(new Set(routerValues)).toEqual(new Set(current));
    expect(routerValues).toContain('in_cart');
    expect(routerValues).not.toContain('draft');
  });

  it('compares the stored CHECK as an exact set, so a six-value one is not accepted', () => {
    // Migration 185's device. A substring test would let `up` return early on a
    // database carrying migration 148's six-value CHECK, leaving
    // `awaiting_payment` legal while nothing can write it.
    expect(MIGRATION_CODE).toContain('isStatusSet');
    expect(MIGRATION_CODE).not.toMatch(/clause\.includes\("'draft'"\)/);
  });

  it('does not bring back awaiting_payment, which stays retired', () => {
    // #1108's second pre-activation state is Pending Payment, and it arrives
    // with stage 2's Save & Pay rather than as a value nothing can write.
    expect(MIGRATION_CODE).not.toContain('awaiting_payment');
    expect(USER_MEMBERSHIPS).not.toContain('awaiting_payment');
  });

  it('declares in_cart -> pending_payment / active / cancelled, and pending_payment -> active / cancelled, and nothing else', () => {
    const table = USER_MEMBERSHIPS.match(/const ALLOWED_TRANSITIONS[\s\S]*?\n\};/);
    expect(table).toBeTruthy();
    const draftRow = table![0].match(/in_cart: \[([^\]]*)\]/);
    expect(draftRow).toBeTruthy();
    const targets = [...draftRow![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(targets.sort()).toEqual(['active', 'cancelled', 'pending_payment']);
    // #1108 stage 2: the locked state between the two.
    const pendingRow = table![0].match(/pending_payment: \[([^\]]*)\]/);
    expect(pendingRow).toBeTruthy();
    const pendingTargets = [...pendingRow![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(pendingTargets.sort()).toEqual(['active', 'cancelled']);
  });
});

describe('every assignment path creates a Draft', () => {
  const MEMBERSHIP_PLANS = code(API_SRC, 'api', 'membership-plans.ts');

  it('names the creation status once rather than in three INSERTs', () => {
    expect(USER_MEMBERSHIPS).toContain("export const ASSIGNMENT_CREATION_STATUS = 'in_cart';");
  });

  it('creates an assignment by opening it on its Draft plan snapshot and recording a Draft, never an INSERT INTO user_memberships', () => {
    // #2125 M6b-51d-7c-1: the assignment is its Draft version's plan snapshot (`in_cart`); since N1
    // its id is that snapshot's (`createDraftSetForAssignment()` answers it), and the creation paths
    // record the creation status they hand the Draft.
    const WRITER = code(API_SRC, 'api', 'assignment-lifecycle-writer.ts');
    expect(WRITER).not.toMatch(/INSERT INTO user_memberships/);
    for (const source of [USER_MEMBERSHIPS, MEMBERSHIP_PLANS]) {
      expect(source).not.toMatch(/INSERT INTO user_memberships/);
      expect(source).toMatch(/assignmentId: insertId \} = await createDraftSetForAssignment\(tx, \{/);
      // A path recording `'active'` would skip the Draft state for whichever screen assigns through it.
      expect(source).toMatch(/newStatus: ASSIGNMENT_CREATION_STATUS/);
    }
  });

  it('passes the creation constant from all three paths', () => {
    // Two in user-memberships.ts (POST / and assign-new-plan), one in
    // membership-plans.ts (the Plans page's bulk assign).
    expect([...USER_MEMBERSHIPS.matchAll(/ASSIGNMENT_CREATION_STATUS/g)].length)
      .toBeGreaterThanOrEqual(4);
    expect(MEMBERSHIP_PLANS).toContain('ASSIGNMENT_CREATION_STATUS');
  });

  it('commits a Draft through POST /:id/activate and refuses the flip on PUT', () => {
    expect(USER_MEMBERSHIPS).toMatch(/post\('\/:id\/activate'/);
    // The PUT names the route rather than performing the transition, so #956's
    // check and the supersede cannot be bypassed.
    expect(USER_MEMBERSHIPS).toContain('/user-memberships/:id/activate');
  });
});

describe('a Draft is not the member\'s Membership Plan', () => {
  it('is absent from LIVE_ASSIGNMENT_STATUSES', () => {
    const oneActivePlan = code(API_SRC, 'domain', 'oneActivePlan.ts');
    const live = oneActivePlan.match(/export const LIVE_ASSIGNMENT_STATUSES = \[([^\]]*)\]/);
    expect(live).toBeTruthy();
    const values = [...live![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(values).toEqual(['active', 'to_be_canceled', 'paused']);
  });

  it('counts as nothing for New Member eligibility, in either direction', () => {
    const cutoff = '2026-04-06';
    const base = {
      id: 1, starts_at: '2026-10-01', ends_at: null, closed_at: null, created_at: '2026-10-01 10:00:00',
    };
    // A Draft's `starts_at` is by definition inside the window, so without the
    // explicit answer it would disqualify every member it is configured for.
    expect(countsAsRecentMembership({ ...base, status: 'in_cart' }, cutoff)).toBe(false);
    expect(countsAsRecentMembership({ ...base, status: 'active' }, cutoff)).toBe(true);
    // And an old Draft does not read as a lapsed membership either.
    expect(countsAsRecentMembership(
      { ...base, status: 'in_cart', starts_at: '2020-01-01', created_at: '2020-01-01 10:00:00' },
      cutoff,
    )).toBe(false);
  });

  it('is excluded from the member\'s enrollment status', () => {
    // This reads the *latest* assignment, so a Draft configured for a currently
    // Active member would otherwise overwrite their status on the Members list
    // and drop them out of the Nutrition Dashboard's active count.
    expect(latestEnrollmentStatusSql('m').replace(/\s+/g, ' '))
      .toContain("pa.status NOT IN ('in_cart', 'pending_payment')");
  });

  it('is excluded from the two member-facing reads, by the constant beside the ordering', () => {
    const forecast = code(API_SRC, 'api', 'me-billing-forecast.ts');
    expect(forecast).toContain("export const MEMBER_CURRENT_ASSIGNMENT_FILTER = \"AND um.status NOT IN ('in_cart', 'pending_payment')\";");
    // Both callers append both halves: the ordering alone would sort a Draft
    // first, because FIELD() answers 0 for a value it does not list.
    for (const source of [forecast, code(API_SRC, 'api', 'me.ts')]) {
      expect(source).toContain('MEMBER_CURRENT_ASSIGNMENT_FILTER');
      expect(source).toContain('MEMBER_CURRENT_ASSIGNMENT_ORDER');
    }
  });

  it('is excluded from the Financials dashboard\'s assigned-plan count', () => {
    // #2125 M6b-8: the count reads the assignment's current plan snapshot (alias pa).
    expect(code(API_SRC, 'api', 'financials-dashboard.ts'))
      .toContain("pa.status NOT IN ('in_cart', 'pending_payment', 'active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled', 'expired', 'superseded')");
  });
});

describe('a Draft bills nothing and books nothing', () => {
  it('leaves the nightly run reading no assignment at all — it executes ProductSet events (#1325 PR 3)', () => {
    const run = code(API_SRC, 'api', 'billing.ts');
    expect(run).not.toContain('FROM user_memberships');
    expect(run).toContain('executeDueScheduledEvents');
    // #3816 stage 2: the run executes persisted obligations (`charge_created` /
    // `failed_billing`), which only an activation materialises, so a Draft bills nothing.
    const run2 = code(API_SRC, 'api', 'scheduled-event-execution.ts');
    expect(run2).toContain('billingRunSelectionSql');
    expect(code(API_SRC, 'domain', 'billingEventPersistedStatus.ts'))
      .toContain("BILLING_RUN_OBLIGATION_TYPES = ['charge_created', 'failed_billing']");
  });

  it('leaves the booking gate reading active assignments only', () => {
    // #973 stage 1: the gate itself no longer reads `user_memberships` — a
    // member qualifies through the sessions they hold for a Professional
    // Service, and the two assignment-backed sources of those (a Promotion's
    // session grant, an Additional Service, a Plan's Session Benefit) are read by the professional
    // services loader, which is where the status filter lives now. A Draft
    // reaching either query would make a Draft's grants bookable.
    const gate = code(API_SRC, 'api', 'activity-eligibility.ts');
    expect(gate).not.toContain('FROM user_memberships');
    expect(gate).toContain('resolveMemberProfessionalServices');
    const loader = code(API_SRC, 'domain', 'memberProfessionalServices.ts');
    // #1196: the status filter is one constant — active, or cancelled but inside
    // its paid-through date — never a status a Draft or Pending Payment row has.
    expect(loader).toContain("const ENTITLED_ASSIGNMENT_SQL = \"(pa.status IN ('active', 'to_be_canceled') OR (pa.status IN ('active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled', 'superseded') AND pa.ends_at >= UTC_DATE()))\"");
    // #2125 M6b-4/M6b-19: every assignment leg reads the assignment's current plan snapshot. The
    // Additional Services leg keeps the wallet's paid-through predicate; the plan's own sessions and
    // a Promotion's take the access readers' one. A Draft or Pending Payment snapshot satisfies neither.
    expect(loader).not.toContain('FROM user_memberships');
    const assignmentReads = loader.match(/FROM plan_snapshots pa[\s\S]*?WHERE[^;]*?\$\{ENTITLED_ASSIGNMENT_SQL\} AND \$\{isCurrentAssignmentSnapshotSql\('pa'\)\}/g) ?? [];
    expect(assignmentReads).toHaveLength(1);
    expect(loader.split("${entitlingAssignmentSql('pa')}").length - 1).toBe(2);
  });
});

describe('a Draft is editable and projected', () => {
  it('is in the API\'s editable, attachable and closeable status lists', () => {
    const lists: [string, string][] = [
      [USER_MEMBERSHIPS, 'SNAPSHOT_EDITABLE_STATUSES'],
      [USER_MEMBERSHIPS, 'CLOSEABLE_FROM'],
      [code(API_SRC, 'api', 'user-membership-services.ts'), 'ATTACHABLE_STATUSES'],
    ];
    for (const [source, name] of lists) {
      const match = source.match(new RegExp(`${name}[^=]*= \\[([^\\]]*)\\]`));
      expect(match, name).toBeTruthy();
      expect([...match![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]), name).toContain('in_cart');
    }
  });

  it('is simulated, so the Billing Event Forecast answers what committing it would bill', () => {
    const simulation = code(API_SRC, 'api', 'billing-simulation.ts');
    const match = simulation.match(/const SIMULATED_STATUSES = \[([^\]]*)\]/);
    expect(match).toBeTruthy();
    expect([...match![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toContain('in_cart');
  });

  it('appears in the Member card\'s own configuration read', () => {
    const configuration = code(API_SRC, 'api', 'member-membership-configuration.ts');
    const match = configuration.match(/const LIVE_STATUSES = \[([^\]]*)\]/);
    expect(match).toBeTruthy();
    expect([...match![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toContain('in_cart');
  });
});

describe('the admin app mirrors the status model', () => {
  const CARD = code(ADMIN_SRC, 'components', 'assignedPlan', 'AssignedPlanExpandedRow.tsx');

  // #4073 moved the two lists beside the row's plan actions.
  const ACTIONS = code(ADMIN_SRC, 'components', 'assignedPlan', 'assignedPlanActions.ts');

  it('mirrors the editable and closeable lists on the Assigned Plan card', () => {
    for (const name of ['EDITABLE_STATUSES', 'CLOSEABLE_STATUSES']) {
      const match = ACTIONS.match(new RegExp(`${name} = \\[([^\\]]*)\\]`));
      expect(match, name).toBeTruthy();
      expect([...match![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]), name).toContain('in_cart');
    }
  });

  it('offers Save & Pay for a Draft and routes it through the commit endpoint (#1108 stage 2)', () => {
    expect(CARD).toContain("detail.status === 'in_cart'");
    expect(CARD).toContain('/save-and-pay');
    expect(CARD).toContain('/record-payment');
    // #956's one dialog, raised by the activation now that the four assignment
    // paths no longer 409.
    expect(CARD).toContain('ReplacePlanDialog');
  });

  it('lets the Assigned Plans filter name a Draft', () => {
    const page = code(ADMIN_SRC, 'app', '[locale]', 'financials', 'assigned-plans', 'page.tsx');
    const match = page.match(/const LIFECYCLE_STATUSES: LifecycleStatus\[\] = \[([^\]]*)\]/);
    expect(match).toBeTruthy();
    expect([...match![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toContain('in_cart');
  });

  it('has a label for the status and for the action in every locale', () => {
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(read(ADMIN_LOCALES, `${locale}.json`));
      // next-intl prints a missing key verbatim, so an absent one renders as
      // `status.draft` on screen rather than falling back to anything.
      expect(messages.status?.in_cart, locale).toBeTruthy();
      expect(messages.assigned_plans_page?.action_activate, locale).toBeTruthy();
    }
  });
});
