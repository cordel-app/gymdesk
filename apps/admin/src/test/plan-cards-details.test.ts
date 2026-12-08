import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

// #4072 — Membership Plan cards carry the Product card's *Show all attributes*
// expander, and `⋮ → Details` expands that same read-only body in place
// instead of opening the retired PlanDetailModal.
const PLANS_DIR = join(__dirname, '..', 'app', '[locale]', 'plans');
const page = readFileSync(join(PLANS_DIR, 'page.tsx'), 'utf-8');
const card = readFileSync(join(PLANS_DIR, 'PlanCard.tsx'), 'utf-8');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');

describe('Membership Plan card details (#4072)', () => {
  it('every card has a Show all attributes toggle that expands it in place', () => {
    expect(card).toContain("t('show_all_attributes')");
    expect(card).toContain("t('hide_all_attributes')");
    expect(card).toContain('aria-expanded={expanded}');
    expect(card).toContain('{expanded && children}');
  });

  it('the card and the List row expand into the one read-only body', () => {
    expect(page).toContain('function renderPlanBody(plan: Plan, isEditing: boolean, isPriceHistoryOpen: boolean)');
    expect(page).toContain('{renderPlanBody(plan, false, priceHistoryOpen.has(plan.id))}');
    expect(page).toContain('{isExpanded && renderPlanBody(plan, isEditing, isPriceHistoryOpen)}');
  });

  it('Details expands the plan instead of opening a separate modal', () => {
    expect(existsSync(join(PLANS_DIR, 'PlanDetailModal.tsx'))).toBe(false);
    expect(page).not.toContain('PlanDetailModal');
    expect(page).toContain("{ kind: 'details' as const, label: t('plans.details'), onClick: () => openDetails(plan) }");
    const fn = page.slice(page.indexOf('function openDetails'));
    expect(fn.slice(0, fn.indexOf('\n  }\n'))).toContain('setExpanded((prev) => new Set(prev).add(plan.id))');
  });

  it('the read-only body has no audit section, only the Audit Log link', () => {
    const body = page.slice(page.indexOf('function renderPlanBody'), page.indexOf('function renderInlineNewRow'));
    expect(body).not.toContain('created_by');
    expect(body).not.toContain('modified_by');
    expect(body).toContain('<ViewAuditLogButton entityType="membership_plan" entityId={plan.id} size="small" />');
  });

  it('the toggle labels resolve in every locale', () => {
    for (const code of ['en', 'es', 'ca']) {
      const plans = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8')).plans;
      expect(plans.show_all_attributes).toBeTruthy();
      expect(plans.hide_all_attributes).toBeTruthy();
    }
  });
});
