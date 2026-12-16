// #4073 — an Assigned Plan's `⋮` is in the collapsed row's own Actions column,
// reachable without expanding the row, and the expanded body draws no second one.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignedPlanActionKeys } from '@/components/assignedPlan/assignedPlanActions';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const table = read('components/assignedPlan/AssignedPlansTable.tsx');
const body = read('components/assignedPlan/AssignedPlanExpandedRow.tsx');

describe('#4073 which actions a row offers', () => {
  it('offers a Draft Edit, Details, its Billing Events and Save & Pay', () => {
    expect(assignedPlanActionKeys('in_cart')).toEqual(['edit', 'details', 'view_billing_events', 'save_and_pay']);
  });
  it('drops Edit on a Draft already being edited, and Save & Pay when embedded', () => {
    expect(assignedPlanActionKeys('in_cart', { editing: true })).not.toContain('edit');
    expect(assignedPlanActionKeys('in_cart', { embedded: true })).not.toContain('save_and_pay');
  });
  it('keeps Edit (as Done Editing) on a running plan being edited', () => {
    expect(assignedPlanActionKeys('active', { editing: true })).toContain('edit');
  });
  it('offers the two payments on a Pending Payment plan and no Edit', () => {
    expect(assignedPlanActionKeys('pending_payment')).toEqual(
      ['details', 'view_billing_events', 'record_cash_payment', 'send_payment_link'],
    );
  });
  it('offers no status move on an active or paused plan (#4257 stage 6: the toggle\'s)', () => {
    expect(assignedPlanActionKeys('active')).toEqual(['details', 'view_billing_events']);
    expect(assignedPlanActionKeys('paused')).toEqual(['edit', 'details', 'view_billing_events']);
  });
  it('offers no Edit on an active plan, in or out of the Member card (#4478)', () => {
    expect(assignedPlanActionKeys('active')).not.toContain('edit');
    expect(assignedPlanActionKeys('active', { embedded: true })).not.toContain('edit');
  });
  it('offers only Details and Billing Events on a cancelled plan', () => {
    expect(assignedPlanActionKeys('cancelled')).toEqual(['details', 'view_billing_events']);
  });
});

describe('#4073 the menu is the collapsed row\'s', () => {
  it('the gym-scope list declares an Actions column rendering the menu', () => {
    expect(table).toContain("{ header: t('col_actions'), mobile: 'actions', render: actionsCell }");
    expect((table.match(/mobile: 'actions'/g) ?? []).length).toBe(2);
  });
  it('a click on the menu cell never reaches the row\'s expand toggle', () => {
    expect(table).toMatch(/const actionsCell = \(row: T\) => \(\s*<span onClick=\{\(e\) => e\.stopPropagation\(\)\}>/);
  });
  it('a chosen action opens the row and is handed to its body', () => {
    expect(table).toContain('actionRequest={actionRequests[row.id] ?? null}');
    expect(body).toMatch(/actionRequest\.seq <= performedSeqRef\.current/);
  });
  it('the expanded body draws no menu of its own', () => {
    expect(body).not.toContain('<ContextMenu');
    expect(body).not.toContain('menuItems');
  });
  it('labels the Actions column in every locale', () => {
    for (const code of ['en', 'es', 'ca']) {
      const json = JSON.parse(read(`../locales/base/${code}.json`));
      expect(json.assigned_plans_page.col_actions, code).toBeTypeOf('string');
    }
  });
});

describe('#4434 a plan added beside its In Cart set\'s own', () => {
  it('offers only Details and View billing events, in or out of the Member card', () => {
    for (const status of ['in_cart', 'pending_payment']) {
      expect(assignedPlanActionKeys(status, { addedToCart: true })).toEqual(['details', 'view_billing_events']);
      expect(assignedPlanActionKeys(status, { addedToCart: true, embedded: true })).toEqual(['details', 'view_billing_events']);
    }
  });
  it('leaves the cart\'s own In Cart plan as it was', () => {
    expect(assignedPlanActionKeys('in_cart', { addedToCart: false })).toContain('edit');
    expect(assignedPlanActionKeys('in_cart', { addedToCart: false })).toContain('save_and_pay');
  });
});
