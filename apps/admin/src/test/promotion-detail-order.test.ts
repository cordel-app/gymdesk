import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3775: the Membership Plan Promotion is readable without entering Edit mode,
// Suitable Membership Plans sits right under Applies To and the Membership
// Plan Promotion comes before Session Promotion.
const src = readFileSync(join(__dirname, '../app/[locale]/promotions/page.tsx'), 'utf8');

function fn(name: string): string {
  const start = src.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const next = src.indexOf('\n  function ', start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

function inOrder(body: string, parts: string[]) {
  let at = -1;
  for (const part of parts) {
    const i = body.indexOf(part, at + 1);
    expect(i, `${part} after previous`).toBeGreaterThan(at);
    at = i;
  }
}

describe('#3775 Promotion detail', () => {
  it('shows the Membership Fee row read-only whatever its action', () => {
    const view = fn('renderMembershipFeeView');
    expect(view).not.toContain("t('no_membership_fee_benefit')");
    expect(view).toContain('stored ?? defaultMfDraft()');
  });

  it('orders the expanded card: Applies To, Suitable Plans, Membership Fee, Session', () => {
    inOrder(fn('renderExpandedSection'), [
      'renderMainView(promo)',
      'renderSuitablePlansView(promo)',
      'renderMembershipFeeSection(promo)',
      'renderProductBenefitSection(promo, cfg)',
    ]);
    inOrder(fn('renderExpandedSection'), ['renderMainFields()', 'renderSuitablePlansFields()']);
  });

  it('uses the same order in the create form', () => {
    inOrder(fn('renderCreateSection'), [
      'renderMainFields()',
      'renderSuitablePlansFields()',
      "'section_membership_fee_benefits'",
      'PRODUCT_BENEFIT_SECTIONS.map',
    ]);
  });

  it('keeps Suitable Plans out of the Membership Plan Promotion section', () => {
    expect(fn('renderPlanScopeFields')).not.toContain('section_suitable_plans');
    expect(fn('renderPlanScopeView')).not.toContain('section_suitable_plans');
  });
});
