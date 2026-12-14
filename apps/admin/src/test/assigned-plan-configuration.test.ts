import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #635 stage 6 — the Assigned Membership Plan exposes the same structure as the
// Membership Plan it came from, edited section by section.
//
// §9: Billing & Duration (Free Period / Paid Duration / Bonus Duration) plus
// One-off / Session / Period Benefits. §10: each section has its own
// Edit/Save/Cancel, only the section being edited is unlocked, and no
// CrudModal is introduced. §6: no Product-keyed Membership Fee *Benefit*
// section — the assignment's own Membership Fee is part of Billing & Duration,
// which is a different thing.
//
// #772 adds the one Membership Fee benefit the Assigned Plan does carry: the
// **Personal Membership Fee Benefit**, a `No benefit` / `% discount` pair that
// belongs to the contract rather than to a Promotion and never expires. It is
// its own section, with the same Edit/Save/Cancel shape, and it is still not a
// Charge Benefit: nothing about it is keyed on a Product.
//
// This repo has no component-test infra for apps/admin (see docs/architecture.md's
// TL;DR), so — like plans-benefit-sections.test.ts (#635 stage 1) — the
// structure is pinned by scanning the component source and the locale files.

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const ASSIGNED_PLANS_DIR = join(__dirname, '..', 'components', 'assignedPlan');
const CONFIGURATION = join(ASSIGNED_PLANS_DIR, 'AssignedPlanConfiguration.tsx');
const EXPANDED_ROW = join(ASSIGNED_PLANS_DIR, 'AssignedPlanExpandedRow.tsx');
const LOCALE_CODES = ['en', 'es', 'ca'] as const;

type Messages = Record<string, unknown>;

function loadLocale(code: string): Messages {
  return JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
}

function namespaceKeys(messages: Messages): Set<string> {
  const ns = messages.assigned_plans_page;
  if (ns == null || typeof ns !== 'object') return new Set();
  return new Set(Object.keys(ns as Record<string, unknown>));
}

// Comments name the sections and the ticket paragraphs, so every scan below
// runs on comment-free code.
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const src = stripComments(readFileSync(CONFIGURATION, 'utf-8'));
const rowSrc = stripComments(readFileSync(EXPANDED_ROW, 'utf-8'));
const locales = Object.fromEntries(LOCALE_CODES.map((c) => [c, loadLocale(c)])) as Record<
  (typeof LOCALE_CODES)[number],
  Messages
>;

// #635 stage 13 added the fourth field, Pre-paid Duration. #892 (migration 201)
// renamed all four: they are counts of the assignment's own Billing Frequency
// periods, not of calendar months.
const DURATION_FIELDS = ['free_periods', 'paid_periods', 'pay_beforehand_periods', 'bonus_periods'] as const;
const BENEFIT_SECTIONS = ['oneoff', 'session', 'periodical'] as const;

describe('Assigned Plan: Billing & Duration (#635 §7/§9)', () => {
  it('renders its own section with Free Period, Paid, Pre-paid and Bonus Duration', () => {
    expect(src).toContain('section_billing_duration');
    for (const field of DURATION_FIELDS) {
      expect(src, `${field} missing from DURATION_FIELDS`).toMatch(
        new RegExp(`DURATION_FIELDS[\\s\\S]{0,120}'${field}'`),
      );
    }
  });

  it('also exposes the frozen cadence and Membership Fee of the snapshot', () => {
    for (const key of ['label_billing_interval', 'label_billing_unit', 'label_membership_fee']) {
      expect(src, `the section does not render "${key}"`).toContain(key);
    }
  });

  // Stage 13: the Pre-paid Duration is sent like the other three — blank means
  // "not configured", which the API stores as NULL and reads differently from 0.
  it('sends the Pre-paid Duration, blank included', () => {
    // #2093 stage 3: the payload is built in lib/durationEditing (tested there).
    expect(src).toContain('billingDurationPayload(durationForm)');
  });

  it('saves it to the assignment, never to the Membership Plan (§15)', () => {
    // #2966 stage 10: the paths are configurationEndpoints()'s (tested in its own file).
    expect(src).toContain('apiFetch(endpoints.billingDuration');
    expect(src, 'the editor writes to a membership-plans endpoint').not.toContain('/membership-plans/');
  });
});

describe('Assigned Plan: One-off / Session / Period Benefits (#635 §3–§5/§9)', () => {
  it('has one independently edited section per benefit kind', () => {
    for (const section of BENEFIT_SECTIONS) {
      expect(src, `${section} missing from BENEFIT_SECTIONS`).toMatch(
        new RegExp(`section: '${section}'`),
      );
    }
    for (const key of ['benefits_oneoff', 'benefits_session', 'benefits_period']) {
      expect(src, `the card does not render "${key}"`).toContain(key);
    }
  });

  it('edits each section in place on the shared grid, never a second form (#2835)', () => {
    expect(src).not.toContain('ProductBenefitEditor');
    expect(src).toContain("from '@/components/ProductBenefits'");
    expect(src).toContain('renderAdjustmentValue=');
    expect(src).toContain('renderRowAction=');
    expect(src).toContain('canRemoveLine(');
  });

  it('saves each section to its own assignment endpoint', () => {
    for (const endpoint of ['oneoff-benefits', 'session-benefits', 'periodical-benefits']) {
      expect(src, `no route for "${endpoint}"`).toContain(endpoint);
    }
    expect(src).toContain('apiFetch(endpoints.benefits(section, endpoint)');
  });

  // #924 stage 1: the hand-rolled table this section used to render — its own
  // columns, its own widths, its own single money column — is gone, replaced by
  // the shared grid every Product section of every card renders from. The
  // prices are still the frozen ones; where they come from is asserted in
  // assigned-plan-benefit-columns.test.ts.
  it('shows the frozen line through the shared read-only grid (#916/§4)', () => {
    expect(src).toContain('ProductBenefitView');
    expect(src, 'a second benefit table is still rendered here').not.toContain('<table');
  });
});

describe('Assigned Plan configuration: editing rules (#635 §10)', () => {
  it('unlocks one section at a time', () => {
    // A single `editing` value names the open section; every other section's
    // Edit button is disabled while it is set.
    expect(src).toMatch(/const \[editing, setEditing\] = useState<'billing' \| 'fee_benefit' \| BenefitSection \| null>/);
    expect(src).toMatch(/disabled=\{editing !== null\}/);
  });

  it('introduces no editing modal (the #2478 detail modals only read)', () => {
    expect(src).not.toContain('CrudModal');
    expect(src.replace(/\b(ProductDetailModal|PromotionDetailModal)\b/g, '')).not.toContain('Modal');
  });

  it('adds no Product-keyed Membership Fee Benefits section (§6)', () => {
    // #635 §6's rule, unchanged: the Charge-Benefit vocabulary has no place
    // here. #772's section is keyed on nothing but the assignment itself.
    expect(src).not.toContain('benefits_membership_fee');
    expect(src).not.toContain('charge_benefit');
  });

  it("edits the Personal Membership Fee Benefit as the fee row's Direct Adjustment (#772, #2835, #4338)", () => {
    expect(src).toContain('section_membership_fee_benefit');
    // No separate form: the fee row's own cells become the selector and the value input.
    expect(src).not.toContain('label_personal_fee_benefit');
    expect(src).toContain('renderDirectAdjustment={(row, idx) => feeAdjustmentCell(row, idx, adjustmentSelect)}');
    expect(src).toContain('renderAdjustmentValue={(row, idx) => feeAdjustmentCell(row, idx, adjustmentValueInput)}');
  });

  it('shows an unset Adjustment Value as — in muted theme text, never a disabled grey box (#4399)', () => {
    const fn = src.slice(src.indexOf('function adjustmentValueInput('), src.indexOf('function feeAdjustmentCell('));
    expect(fn).toContain('if (!adjustmentTakesValue(adj.action))');
    expect(fn).toContain('style={{ color: mutedTextColor }}>—</span>');
    // The input stays for an adjustment that takes a value, with no hard-coded dimming.
    expect(fn).toContain('data-adjustment-value');
    expect(fn).not.toContain('opacity');
    expect(fn).not.toContain('!enabled');
  });

  it('saves the Personal Membership Fee Benefit to its own endpoint (#772)', () => {
    expect(src).toContain('apiFetch(endpoints.feeBenefit');
    // Replace-all through the one payload rule (`no_benefit` sends no value).
    expect(src).toContain('feeAdjustmentPayload(feeAdjustments[0] ?? sharedFeeAdjustment)');
  });

  it('is rendered by the Assigned Plans expanded row, from the assignment snapshot', () => {
    expect(rowSrc).toContain('<AssignedPlanConfiguration');
    expect(rowSrc).toContain('snapshot={detail.snapshot}');
  });
});

describe('Assigned Plan configuration: locales', () => {
  const REQUIRED_KEYS = [
    // #924 stage 5 removed the `MEMBERSHIP PLAN CONFIGURATION` heading these
    // five sections used to nest under: they are the card's own sections now,
    // and `section_configuration` is gone from the namespace with it.
    'section_billing_duration',
    'label_pay_beforehand_periods',
    'label_free_periods', 'label_paid_periods', 'label_bonus_periods',
    'label_billing_interval', 'label_billing_unit', 'label_membership_fee',
    // #892 — a duration reads in the unit it is counted in.
    'months_value', 'periods_value_plain', 'duration_periods_hint',
    'not_configured', 'snapshot_edit_hint',
    'col_product', 'col_quantity', 'col_frequency', 'inactive_item_tag',
    // #924 stage 1 — the three columns the shared grid added to these sections,
    // and the labels their cells resolve.
    'col_item_action', 'col_original_price', 'col_final_price', 'benefit_total_price',
    'item_action_no_benefit', 'item_action_waive', 'item_action_percentage_discount',
    'session_frequency_none', 'session_frequency_once', 'session_frequency_week',
    'session_frequency_four_weeks', 'session_frequency_month', 'session_frequency_year',
    'no_oneoff_benefits', 'no_session_benefits', 'no_period_benefits',
    'add_oneoff_benefit', 'add_session_benefit', 'add_period_benefit',
    'unit_day', 'unit_week', 'unit_month', 'unit_year',
    // #772 — the Personal Membership Fee Benefit section.
    'section_membership_fee_benefit', 'label_personal_fee_benefit',
    'label_personal_fee_benefit_percentage', 'personal_fee_benefit_no_benefit',
    'personal_fee_benefit_percentage_discount', 'personal_fee_benefit_percentage_value',
    'personal_fee_benefit_hint',
  ];

  it('has every new key in every locale (next-intl has no fallback)', () => {
    for (const code of LOCALE_CODES) {
      const keys = namespaceKeys(locales[code]);
      const missing = REQUIRED_KEYS.filter((k) => !keys.has(k));
      expect(missing, `${code}.json is missing assigned_plans_page keys`).toEqual([]);
    }
  });
});

// #4337 — the Membership Fee Benefit grid and the three Product sections are one
// table read in four parts: every prop that adds or removes a column of the shared
// `ProductBenefitView` grid must be the same on both calls, or the fee grid's columns
// sit at other positions than the sections' below it.
describe('Assigned Plan: benefit grids share one column set (#4337)', () => {
  const COLUMN_PROPS = [
    'showFrequency', 'benefitContext', 'showPrices', 'showBreakdown', 'showMember',
    'showDirectDiscount', 'showRequirement', 'showPlanMandatory', 'showSharingType',
    'renderIncluded', 'renderRowAction',
  ] as const;
  const calls = src.split('<ProductBenefitView').slice(1).map((chunk) => chunk.slice(0, chunk.indexOf('/>')));

  it('renders the fee grid and the section grid', () => {
    expect(calls).toHaveLength(2);
  });

  it.each(COLUMN_PROPS)('passes %s to both grids or to neither', (prop) => {
    const present = calls.map((c) => new RegExp(`\\b${prop}\\b`).test(c));
    expect(present[0], `${prop} differs between the fee grid and the sections`).toBe(present[1]);
  });
});
