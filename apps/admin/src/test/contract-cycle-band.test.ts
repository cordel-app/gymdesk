// #3726 — the Billing Event Simulation chart draws a non-renewing contract's one
// complete cycle as a band: from the anchor to the day after its last day.
import { describe, expect, it } from 'vitest';
import { contractCycleBand } from '@/lib/billingEventSimulation';

const DAY = 24 * 60 * 60 * 1000;

describe('contractCycleBand', () => {
  it('spans the anchor to the day after the contract end', () => {
    const band = contractCycleBand({ anchor_date: '2026-10-05', contract_end: '2026-11-04', dates: [] });
    expect(band).toEqual({ from: Date.UTC(2026, 9, 5), to: Date.UTC(2026, 10, 4) + DAY });
  });

  it('draws nothing for a contract that does not end', () => {
    expect(contractCycleBand({ anchor_date: '2026-10-05', contract_end: null, dates: [] })).toBeNull();
    expect(contractCycleBand(null)).toBeNull();
  });
});
