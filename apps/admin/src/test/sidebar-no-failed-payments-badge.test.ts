import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3639 — the sidebar no longer shows the red failed-payments count beside
// Payments & Billing → Billing Events. The Billing Events page, its filters and
// the dashboard's failed-payments card (which links to the same queue) stay.
// #4453 replaced that card with Failed / Overdue, which opens the list too.

const src = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');

describe('#3639 sidebar failed-payments badge', () => {
  it('the sidebar neither polls the failed-payments count nor passes a badge', () => {
    const sidebar = src('components/Sidebar.tsx');
    expect(sidebar).not.toMatch(/useFailedPaymentsAttention|failed_payments_badge|badge=/);
  });

  it('a navigation group renders no badge', () => {
    expect(src('components/NavGroup.tsx')).not.toMatch(/badge/i);
  });

  it('the dashboard links its Failed / Overdue card to the Billing Events list (#4453)', () => {
    expect(src('app/[locale]/payments/dashboard/page.tsx'))
      .toMatch(/status: summary\.drilldown_statuses\.failed_overdue/);
  });
});
