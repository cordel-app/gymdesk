import { describe, expect, it } from 'vitest';
import adminCa from '../../locales/base/ca.json';
import adminEn from '../../locales/base/en.json';
import adminEs from '../../locales/base/es.json';
import memberCa from '../../../member/locales/base/ca.json';
import memberEn from '../../../member/locales/base/en.json';
import memberEs from '../../../member/locales/base/es.json';

// #4848 — `pending` is the lifecycle the API derives for an activated plan or Product line whose
// start date is ahead. Both apps word it the same way, apart from an item awaiting its payment.
describe('Future activation label (#4848)', () => {
  it.each([
    ['en', 'Future activation', adminEn, memberEn],
    ['es', 'Activación futura', adminEs, memberEs],
    ['ca', 'Activació futura', adminCa, memberCa],
  ] as const)('%s words an activated future start in both apps, and keeps the pending payment', (_l, label, admin, member) => {
    expect(admin.status.pending).toBe(label);
    expect(admin.members.purchase_status_future_activation).toBe(label);
    expect(member.membership.status.pending).toBe(label);
    expect(admin.status.pending_payment).not.toBe(label);
    expect(member.membership.status.pending_payment).not.toBe(label);
  });
});
