// #3681 — the pure status rule of the Mandatory Products register.
import { describe, expect, it } from 'vitest';
import { buildRegister, memberUpToDate, outOfDateMembers, registerCell, type CoverageSource } from '../domain/mandatoryProductRegister';

const src = (over: Partial<CoverageSource> = {}): CoverageSource => ({
  kind: 'plan_line', current: true, unpaid: null, started_on: '2026-01-01', purchase_id: null,
  last_renewal: null, expiry: null, latest_event: null, ...over,
});

describe('registerCell', () => {
  it('no source is Missing', () => {
    expect(registerCell([])).toMatchObject({ status: 'missing', last_renewal: null, purchase_id: null, billing_event_id: null });
  });

  it('a current source with nothing unpaid is Active; an unpaid or ended one is Expired', () => {
    expect(registerCell([src()]).status).toBe('active');
    expect(registerCell([src({ unpaid: 'failed' })]).status).toBe('expired');
    expect(registerCell([src({ unpaid: 'pending' })]).status).toBe('expired');
    expect(registerCell([src({ current: false })]).status).toBe('expired');
    // Any one covering source is enough.
    expect(registerCell([src({ current: false }), src({ kind: 'purchase' })]).status).toBe('active');
  });

  it('the dates: latest renewal of any source; an open-ended covering source has no expiry', () => {
    const cellA = registerCell([
      src({ last_renewal: '2026-03-01', expiry: '2026-03-31' }),
      src({ kind: 'purchase', last_renewal: '2026-05-01', expiry: '2027-04-30' }),
    ]);
    expect(cellA).toMatchObject({ last_renewal: '2026-05-01', expiry: '2027-04-30' });
    expect(registerCell([src({ expiry: null }), src({ expiry: '2026-03-31' })]).expiry).toBeNull();
    expect(registerCell([src({ current: false, expiry: '2026-02-28' })]).expiry).toBe('2026-02-28');
  });

  it('the purchase is the covering coverage\'s earliest; the payment is the latest event', () => {
    const c = registerCell([
      src({ purchase_id: 7, started_on: '2026-02-01', latest_event: { id: 3, date: '2026-02-01' } }),
      src({ purchase_id: 5, started_on: '2026-01-01', latest_event: { id: 9, date: '2026-04-01' } }),
      src({ purchase_id: 2, current: false, started_on: '2025-01-01' }),
    ]);
    expect(c.purchase_id).toBe(5);
    expect(c.billing_event_id).toBe(9);
    expect(registerCell([src({ purchase_id: 2, current: false, started_on: '2025-01-01' }),
      src({ purchase_id: 4, current: false, started_on: '2025-06-01' })]).purchase_id).toBe(4);
  });
});

describe('buildRegister', () => {
  it('is every product × member, sorted by product then member, and drives up-to-date', () => {
    const rows = buildRegister(
      [{ id: 2, name: 'Licence' }, { id: 1, name: 'Insurance' }],
      [{ id: 11, name: 'Bea' }, { id: 10, name: 'Ana' }],
      (p, m) => (p === 1 && m === 10 ? [src()] : []),
    );
    expect(rows.map((r) => [r.product.name, r.member.name, r.status])).toEqual([
      ['Insurance', 'Ana', 'active'], ['Insurance', 'Bea', 'missing'],
      ['Licence', 'Ana', 'missing'], ['Licence', 'Bea', 'missing'],
    ]);
    expect(memberUpToDate(rows, 10)).toBe(false);
    expect(memberUpToDate(rows.filter((r) => r.product.id === 1), 10)).toBe(true);
  });
});

describe('#3681 stage 2 — payment_status and outOfDateMembers()', () => {
  it('an Expired cell names the unpaid status of its current source; others carry none', () => {
    expect(registerCell([src({ unpaid: 'failed' })]).payment_status).toBe('failed');
    expect(registerCell([src({ current: false })]).payment_status).toBeNull();
    expect(registerCell([src()]).payment_status).toBeNull();
    expect(registerCell([]).payment_status).toBeNull();
  });

  it('lists only members with a Missing or Expired Product, a lapse first, then by name', () => {
    const rows = buildRegister(
      [{ id: 1, name: 'Insurance' }, { id: 2, name: 'Licence' }],
      [{ id: 10, name: 'Ana' }, { id: 11, name: 'Bea' }, { id: 12, name: 'Carl' }],
      (p, m) => {
        if (m === 10) return [src()]; // Ana: both Active
        if (m === 11) return p === 1 ? [] : [src()]; // Bea: Insurance Missing
        return p === 2 ? [src({ unpaid: 'overdue' })] : [src()]; // Carl: Licence Expired
      },
    );
    expect(outOfDateMembers(rows)).toEqual([
      { member_id: 12, name: 'Carl', products: [{ product_id: 2, product_name: 'Licence', status: 'expired', payment_status: 'overdue' }] },
      { member_id: 11, name: 'Bea', products: [{ product_id: 1, product_name: 'Insurance', status: 'missing', payment_status: null }] },
    ]);
  });
});
