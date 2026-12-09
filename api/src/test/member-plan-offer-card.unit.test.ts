import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  avatarInitials, initialPaymentDisplay, planAccessNames,
} from '../../../apps/member/src/lib/memberPlanCatalogue';

// #4200 — the Members App's Add Plan card: initials for an item with no picture,
// the struck-through Initial Payment, and the plan's access in the collapsed card.

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('avatarInitials()', () => {
  it('takes the first letter of the first two words', () => {
    expect(avatarInitials('Personal Training Pack')).toBe('PT');
    expect(avatarInitials('summer - promo')).toBe('SP');
  });
  it('takes up to two characters of a one-word name', () => {
    expect(avatarInitials('Locker')).toBe('LO');
    expect(avatarInitials('X')).toBe('X');
  });
  it('never returns more than two characters, nor an empty string', () => {
    expect(avatarInitials('Àlex Ñu Zeta').length).toBe(2);
    expect(avatarInitials('Àlex Ñu Zeta')).toBe('ÀÑ');
    expect(avatarInitials('')).toBe('?');
    expect(avatarInitials('  ')).toBe('?');
  });
});

describe('initialPaymentDisplay()', () => {
  it('shows only the original amount while nothing is selected', () => {
    expect(initialPaymentDisplay(40, 40, false)).toEqual({ value: 40, struck: null });
    expect(initialPaymentDisplay(40, undefined, false)).toEqual({ value: 40, struck: null });
  });
  it('strikes the original through beside the re-quote once a selection changed it', () => {
    expect(initialPaymentDisplay(40, 20, true)).toEqual({ value: 20, struck: 40 });
    expect(initialPaymentDisplay(40, 55, true)).toEqual({ value: 55, struck: 40 });
  });
  it('does not strike through a selection that leaves the amount unchanged', () => {
    expect(initialPaymentDisplay(40, 40, true)).toEqual({ value: 40, struck: null });
  });
  it('answers nothing without a quote', () => {
    expect(initialPaymentDisplay(null, null, true)).toBeNull();
  });
});

describe('planAccessNames()', () => {
  it('lists each service of the included items once, in order', () => {
    expect(planAccessNames([
      { mandatory: true, access: [{ name: 'Gym' }, { name: 'Pool' }] },
      { mandatory: false, access: [{ name: 'Spa' }] },
      { mandatory: true, access: [{ name: 'Pool' }, { name: ' ' }] },
      { mandatory: true },
    ])).toEqual(['Gym', 'Pool']);
  });
});

describe('the Add Plan card (#4200)', () => {
  const card = read('apps/member/src/components/MemberPlanCatalogue.tsx');
  const page = read('apps/member/src/app/[locale]/membership/page.tsx');

  it('has one accessible chevron and puts every section behind it, in order', () => {
    expect(card).toContain('data-plan-expand');
    expect(card).toMatch(/aria-expanded=\{open\} aria-controls=\{detailsId\}/);
    const details = card.slice(card.indexOf('data-plan-details'));
    const order = ['data-plan-optionals', 'data-plan-promotions', 'data-plan-beneficiaries', '<PlanOverviewProducts'];
    const at = order.map((m) => details.indexOf(m));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('shows Access right after the Included summary, and no Final price line', () => {
    const top = card.slice(card.indexOf('export function MemberPlanOfferCard'), card.indexOf('data-plan-details'));
    expect(top.indexOf('data-plan-access')).toBeGreaterThan(top.indexOf('item.includedLabel'));
    expect(top).not.toContain('finalPrice');
  });

  it('re-quotes the plan with the applied Promotion', () => {
    expect(page).toContain('promotion_id=${promotionId}');
  });

  it('locale keys exist in en/es/ca', () => {
    for (const l of ['en', 'es', 'ca']) {
      const m = JSON.parse(read(`apps/member/locales/base/${l}.json`)).membership;
      for (const k of ['plan_optional_summary', 'plan_promotions_summary', 'plan_beneficiaries_heading', 'plan_expand', 'plan_collapse']) {
        expect(m[k]).toBeTruthy();
      }
    }
  });
});
