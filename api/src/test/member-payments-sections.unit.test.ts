/**
 * #4154 — the Members App's Payments tab: Next Payment, Planned Payments and
 * Past Payments are collapsible sections with no card around them, separated by
 * spacing and a hairline, and every past payment is an expandable row (no
 * nested card). This reverses #3299, which drew each past payment on Next
 * Payment's detailed card. #4196 — every payment entry of the three sections
 * is itself the standard Section Card (the Plan and Product cards' look); the
 * sections stay plain. CI runs `npm test` in `api/` only, so the Members
 * App half is gated from here by reading its sources.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const page = readFileSync(resolve(root, 'apps/member/src/app/[locale]/membership/page.tsx'), 'utf8');
const card = readFileSync(resolve(root, 'apps/member/src/components/MemberPaymentsCard.tsx'), 'utf8');

function fnBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, `${name} exists`).toBeGreaterThan(-1);
  const next = source.indexOf('\n  function ', start + 10);
  return source.slice(start, next === -1 ? undefined : next);
}

function stylesBlock(): string {
  return card.slice(card.indexOf('const styles: Record<string, CSSProperties>'));
}

function style(name: string): string {
  const block = stylesBlock();
  const start = block.indexOf(`\n  ${name}: `);
  expect(start, `style ${name} exists`).toBeGreaterThan(-1);
  return block.slice(start, block.indexOf('\n  ', start + 3 + name.length));
}

describe('#4154 Payments sections carry no card', () => {
  it('keeps the three sections in order', () => {
    const tab = fnBody(page, 'renderPaymentsTab');
    const next = tab.indexOf("t('payments.next_heading')");
    const planned = tab.indexOf("t('payments.planned_heading')");
    const past = tab.indexOf("t('payments.past_heading')");
    expect(next).toBeGreaterThan(-1);
    expect(planned).toBeGreaterThan(next);
    expect(past).toBeGreaterThan(planned);
  });

  it('a section wears no Section Card chrome, and sections are divided by a hairline', () => {
    for (const name of ['subcards', 'subcard', 'subcardToggle', 'subcardBody', 'subcardDivider']) {
      expect(style(name)).not.toContain('sectionCardStyle');
    }
    expect(style('subcard')).not.toMatch(/border|background|boxShadow|borderRadius/);
    expect(style('subcardDivider')).toContain('...rowDividerStyle');
  });

  it('Past Payments draws each payment as the expandable row, never the detailed card', () => {
    const tab = fnBody(page, 'renderPaymentsTab');
    const past = tab.slice(tab.indexOf("t('payments.past_heading')"));
    expect(past).toContain('<PastPaymentsList');
    expect(past).toContain('renderItem={(event) => renderPaymentRow(event)}');
    expect(past).not.toContain('BillingEventCard');
    expect(page).not.toContain('renderPastPaymentCard');
  });

  it('an expanded row still shows the payment\'s lines, documents and details', () => {
    const row = fnBody(page, 'renderPaymentRow');
    for (const prop of ['title={paymentTitle(event)}', 'chips={paymentChips(event)}',
      'lines={paymentCardLines(event)}', 'documents={renderPaymentDocuments(event)}',
      'details={paymentDetails(event)}', 'amount={money(billingEventAmount(event))}']) {
      expect(row).toContain(prop);
    }
  });

  it('#4196 — every payment entry is the standard Section Card, spaced like the Plan and Product lists', () => {
    expect(card).toMatch(/import [^;]*sectionCardStyle[^;]*from '@\/lib\/memberChrome'/);
    expect(style('pastEvent')).toContain('...sectionCardStyle');
    expect(style('eventCard')).toContain('...sectionCardStyle');
    // The shared card's look is the theme's: no colour, radius or shadow restated.
    for (const name of ['pastEvent', 'eventCard']) {
      expect(style(name)).not.toMatch(/#[0-9a-fA-F]{3,6}|borderRadius|boxShadow|background/);
    }
    expect(style('subcardBody')).toContain('gap: 8');
    // A payment's own lines stay rows of its card, never nested cards.
    expect(style('pastLine')).not.toContain('sectionCardStyle');
    expect(style('lineList')).not.toContain('sectionCardStyle');
  });
});
