import { describe, expect, it } from 'vitest';
import { type MemberDebtInputRow, rankMemberDebt } from '../domain/memberDebtRanking';

// #4453 — the member debt ranking: one entry per member owing failed or overdue
// obligations, summed in cents, highest first.

const row = (o: Partial<MemberDebtInputRow>): MemberDebtInputRow => ({
  billing_event_id: 1, member_id: 1, event_type: 'charge_created', status: 'failed',
  billing_date: '2026-11-01', created_at: '2026-11-01', attempt_count: 1, amount: '10.00',
  member_name: 'A', member_phone: null, member_image_url: null, ...o,
});

describe('rankMemberDebt', () => {
  it('sums each member\'s failed and overdue obligations and counts them, without float drift', () => {
    const ranked = rankMemberDebt([
      row({ member_id: 1, amount: '0.10' }),
      row({ member_id: 1, amount: '0.20', status: 'overdue' }),
      row({ member_id: 2, amount: '5.00', member_name: 'B' }),
    ]);
    expect(ranked.map((r) => [r.member_id, r.amount, r.event_count])).toEqual([[2, 5, 1], [1, 0.3, 2]]);
  });

  it('ignores anything that is not a problem obligation', () => {
    expect(rankMemberDebt([
      row({ status: 'scheduled' }), row({ status: 'paid' }), row({ status: 'cancelled' }),
      row({ event_type: 'product_purchase' }), row({ event_type: 'card_verification' }), row({ member_id: null }),
    ])).toEqual([]);
  });

  it('breaks a tie on amount by the number of events, then the name', () => {
    const ranked = rankMemberDebt([
      row({ member_id: 1, member_name: 'Zed', amount: '10.00' }),
      row({ member_id: 2, member_name: 'Amy', amount: '10.00' }),
      row({ member_id: 3, member_name: 'Max', amount: '5.00' }),
      row({ member_id: 3, member_name: 'Max', amount: '5.00' }),
    ]);
    expect(ranked.map((r) => r.member_id)).toEqual([3, 2, 1]);
  });
});
