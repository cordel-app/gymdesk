import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { MemberPlanCard, type MemberPlanCardItem } from '../components/MemberPlanCatalogue';
import { focusedPastFilters, pastPaymentsPath } from '../lib/memberPastPayments';

// #4712 — My Plans and My Products are one card with one action, *View last payment*.

const page = readFileSync(join(__dirname, '..', 'app', '[locale]', 'membership', 'page.tsx'), 'utf-8');
const body = (name: string) => {
  const start = page.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  return page.slice(start, page.indexOf('\n  }\n', start));
};
const card = (over: Partial<MemberPlanCardItem>) => renderToStaticMarkup(createElement(MemberPlanCard, {
  item: { key: '1', name: 'Locker', price: '€10', frequency: 'Monthly', ...over },
}));

describe('My Plans and My Products cards (#4712)', () => {
  it('are the same card, with the next payment and the same action on both', () => {
    for (const name of ['renderMyPlans', 'renderMyProducts']) expect(body(name)).toContain('<MemberPlanCard');
    expect(body('myPlanCardItem')).toContain('action: lastPaymentAction(plan.last_payment)');
    expect(body('myProductCardItem')).toContain('action: lastPaymentAction(line.last_payment)');
    for (const name of ['myPlanCardItem', 'myProductCardItem']) expect(body(name)).toContain('nextPayment: nextPaymentText(');
  });

  it('draws the next payment under the period, and not on a card that charges nothing more', () => {
    const html = card({ period: 'Period: a – b', nextPayment: 'Next payment · 1 Jan', action: 'ACTION' });
    expect(html.indexOf('Next payment')).toBeGreaterThan(html.indexOf('Period:'));
    expect(html.indexOf('ACTION')).toBeGreaterThan(html.indexOf('Next payment'));
    expect(card({ nextPayment: 'Next payment · 1 Jan', showCharge: false })).not.toContain('Next payment');
  });

  it('disables the action, and says why, with no payment to open', () => {
    const action = body('lastPaymentAction');
    expect(action).toContain('disabled={!payment}');
    expect(action).toContain("{!payment && <span style={styles.noLastPayment}>{t('membership.no_last_payment')}</span>}");
  });

  it('opens Past Payments on the day of that payment', () => {
    expect(pastPaymentsPath(focusedPastFilters({ billing_event_id: 5, date: '2026-12-01' })))
      .toBe('/me/billing-events/past?date_from=2026-12-01&date_to=2026-12-01');
    expect(pastPaymentsPath(focusedPastFilters(null))).toBe('/me/billing-events/past');
  });

  it.each(['en', 'es', 'ca'])('has no *View payment* label left (%s)', (code) => {
    const { membership } = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${code}.json`), 'utf-8'));
    expect(membership.view_payment).toBeUndefined();
    for (const key of ['view_last_payment', 'no_last_payment', 'next_payment_none', 'product_period']) expect(membership[key]).toBeTruthy();
  });
});
