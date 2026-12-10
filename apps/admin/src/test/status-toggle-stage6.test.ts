// #4257 stage 6 — an Assigned Plan's status is the top-right StatusToggle of its
// expanded card; the row's ⋮ no longer offers Pause, Reactivate or Cancel.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assignedPlanActionKeys,
  assignedPlanStatusToggle,
  CLOSEABLE_STATUSES,
} from '@/components/assignedPlan/assignedPlanActions';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const body = read('components/assignedPlan/AssignedPlanExpandedRow.tsx');
const table = read('components/assignedPlan/AssignedPlansTable.tsx');

const moves = (status: string) =>
  Object.fromEntries((assignedPlanStatusToggle(status) ?? []).map((s) => [s.value, s.move]));

describe('assignedPlanStatusToggle — the transitions the ⋮ items allowed, no more', () => {
  it('an active plan may be paused or cancelled', () => {
    expect(moves('active')).toEqual({ active: null, paused: 'pause', cancelled: 'close' });
  });
  it('a paused plan may be reactivated or cancelled', () => {
    expect(moves('paused')).toEqual({ active: 'reactivate', paused: null, cancelled: 'close' });
  });
  it('a Draft or a Pending Payment plan may only be cancelled', () => {
    for (const s of ['in_cart', 'pending_payment']) {
      expect(moves(s)).toEqual({ active: null, paused: null, cancelled: 'close' });
    }
  });
  it('a cancelled plan shows the toggle with no move', () => {
    expect(moves('cancelled')).toEqual({ active: null, paused: null, cancelled: null });
  });
  it('draws no toggle where no segment names the status and nothing can move', () => {
    for (const s of ['expired', 'active_cancel_at_period_end', 'to_be_canceled', 'superseded']) {
      expect(assignedPlanStatusToggle(s), s).toBeNull();
    }
  });
  it('Cancelled is offered from exactly the closeable statuses', () => {
    for (const s of CLOSEABLE_STATUSES) expect(moves(s).cancelled).toBe('close');
  });
});

describe('the menu no longer manages the status', () => {
  it('offers no Pause, Reactivate or Cancel for any status', () => {
    for (const s of ['in_cart', 'pending_payment', 'active', 'paused', 'cancelled']) {
      const keys = assignedPlanActionKeys(s) as string[];
      expect(keys).not.toContain('pause');
      expect(keys).not.toContain('reactivate');
      expect(keys).not.toContain('close');
    }
  });
  it('keeps the other actions', () => {
    expect(assignedPlanActionKeys('pending_payment')).toContain('send_payment_link');
    expect(assignedPlanActionKeys('in_cart')).toContain('save_and_pay');
    expect(assignedPlanActionKeys('active')).toEqual(['edit', 'details', 'view_billing_events']);
  });
  it('the table declares no label for the removed items', () => {
    expect(table).not.toContain("'action_pause'");
    expect(table).not.toContain("'action_reactivate'");
    expect(table).not.toContain("'action_close'");
  });
});

describe('the expanded card draws the toggle', () => {
  it('renders the shared StatusToggle in the Theme tone in the header', () => {
    expect(body).toContain("import { StatusToggle } from '@/components/StatusToggle'");
    expect(body).toMatch(/<StatusToggle\s+tone="theme"/);
    expect(body).toContain("justifyContent: 'space-between'");
  });
  it('performs the existing routes, Cancel behind its confirmation', () => {
    expect(body).toContain("if (move === 'close') setCloseStep('confirm')");
    expect(body).toContain('/user-memberships/${assignedPlanId}/${action}');
    expect(body).toContain('/user-memberships/${assignedPlanId}/close');
  });
  it('keeps the permission gates: PAYMENTS write for pause/reactivate, admin for cancel', () => {
    expect(body).toContain("seg.move === 'close' ? isAdmin : canWritePayments");
    expect(body).toContain('disabled={actionBusy}');
  });
  it('is only in the gym-scope card — an embedded body draws no header', () => {
    expect(body).toMatch(/\{!embedded && \(\s*<div style=\{\{ marginBottom: 16, display: 'flex'/);
  });
});
