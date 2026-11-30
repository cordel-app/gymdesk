import { afterAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { initialSessionAllowance, initialSessionAllowanceSql } from '../domain/sessionBenefitFrequency';

// #3687 — the wallet's plan_session grant takes the first allowance from SQL; against real
// MySQL it must answer what the engine charges (`initialSessionAllowance()`), so the
// session quantities a member holds and the ones billed agree.

afterAll(async () => {
  await db.end();
});

describe('initialSessionAllowanceSql', () => {
  const cases: Array<[string, string | null, number]> = [
    ['2026-12-10', 'four_weeks', 1],
    ['2026-12-10', 'four_weeks', 4],
    ['2026-12-27', 'four_weeks', 4],
    ['2026-12-28', 'four_weeks', 4], // on the grid: the whole quantity
    ['2027-03-03', 'four_weeks', 3],
    ['2026-11-20', 'four_weeks', 4], // before the rule: unchanged
    ['2026-12-10', 'week', 2],
    ['2026-12-10', null, 2],
  ];

  it.each(cases)('agrees with the engine for %s %s × %d', async (startsAt, frequency, quantity) => {
    const { rows } = await db.query<{ q: number }>(
      `SELECT ${initialSessionAllowanceSql('s.starts_at', 's.frequency', 's.quantity')} AS q
         FROM (SELECT CAST(? AS DATETIME) AS starts_at, ? AS frequency, ? AS quantity) s`,
      [`${startsAt} 00:00:00`, frequency, quantity],
    );
    expect(Number(rows[0].q)).toBe(initialSessionAllowance(quantity, startsAt, frequency as any));
  });
});
