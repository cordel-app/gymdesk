// #3895 stage 4 — the Admin recognises the save-time balance warning by shape and
// resends the save with the confirmation only when Accept is chosen.
import { describe, expect, it } from 'vitest';
import { balanceShortfallsOf, createEntriesBody, updateEntryBody } from '../app/[locale]/members/scheduleEntriesView';

const slot = { weekday: 3, start_time: '09:00', end_time: '10:00', activity_type_id: 1, professional_service_id: 7, center_id: null };
const row = { member_id: 4, member_name: 'Ana', professional_service_id: 7, professional_service_name: 'PT', needed: 2, available: 1, shortfall: 1 };

describe('balanceShortfallsOf', () => {
  it('reads the shortfalls of a 409 balance_shortfall', () => {
    expect(balanceShortfallsOf({ status: 409, body: { code: 'balance_shortfall', shortfalls: [row] } })).toEqual([row]);
  });

  it('leaves any other failure to the error line', () => {
    expect(balanceShortfallsOf({ status: 409, body: { code: 'active_plan_exists', shortfalls: [row] } })).toBeNull();
    expect(balanceShortfallsOf({ status: 400, body: { code: 'balance_shortfall', shortfalls: [row] } })).toBeNull();
    expect(balanceShortfallsOf({ status: 409, body: { code: 'balance_shortfall', shortfalls: [] } })).toBeNull();
    expect(balanceShortfallsOf(new Error('boom'))).toBeNull();
    expect(balanceShortfallsOf(null)).toBeNull();
  });
});

describe('save bodies', () => {
  it('carry the confirmation only on Accept', () => {
    expect(createEntriesBody([slot], [4])).not.toHaveProperty('confirm_balance_shortfall');
    expect(createEntriesBody([slot], [4], true)).toMatchObject({ confirm_balance_shortfall: true });
    expect(updateEntryBody(slot, slot, [4])).not.toHaveProperty('confirm_balance_shortfall');
    expect(updateEntryBody(slot, slot, [4], true)).toMatchObject({ confirm_balance_shortfall: true });
  });
});
