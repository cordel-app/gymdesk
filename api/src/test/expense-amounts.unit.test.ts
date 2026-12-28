// #4833 — the money of an expense line: exact, rounded to the cent, with the deductible part
// of the tax apart from the tax itself. Pure, no DB.
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { amountToCents, centsToAmount, expenseLineAmounts, expenseTotalCents } from '../domain/expenseAmounts';
import { DEFAULT_EXPENSE_CATEGORIES } from '../domain/expenseCategories';

const line = (over: Partial<Parameters<typeof expenseLineAmounts>[0]> = {}) => expenseLineAmounts({
  quantity: '1', unit_price: '100', discount_percent: '0', tax_rate: '21', deductible_tax_rate: '100', ...over,
});

describe('expenseLineAmounts', () => {
  it.each([
    ['a fully deductible tax', {}, ['100.00', '21.00', '21.00']],
    ['a half deductible tax (a car)', { deductible_tax_rate: '50' }, ['100.00', '21.00', '10.50']],
    ['a tax that is not deductible', { deductible_tax_rate: '0' }, ['100.00', '21.00', '0.00']],
    ['no tax', { tax_rate: '0', deductible_tax_rate: '0' }, ['100.00', '0.00', '0.00']],
    ['a discount before tax', { quantity: '3', unit_price: '19.99', discount_percent: '10' }, ['53.97', '11.33', '11.33']],
    ['a whole discount', { discount_percent: '100' }, ['0.00', '0.00', '0.00']],
    ['a price in fractions of a cent', { quantity: '1234.567', unit_price: '0.1234' }, ['152.35', '31.99', '31.99']],
    ['half a cent, up (1.005 is 1.00 in floats)', { unit_price: '1.005', tax_rate: '0' }, ['1.01', '0.00', '0.00']],
    ['the largest quantity and price', { quantity: '999999999.999', unit_price: '0.0001', tax_rate: '0' }, ['100000.00', '0.00', '0.00']],
  ])('%s', (_name, over, [base, tax, deductible]) => {
    expect(line(over)).toEqual({ base_amount: base, tax_amount: tax, deductible_tax_amount: deductible });
  });
});

describe('totals', () => {
  it('adds the rounded lines, tax included', () => {
    const thirds = [1, 2, 3].map(() => line({ unit_price: '0.335', tax_rate: '10' }));
    expect(thirds[0]).toMatchObject({ base_amount: '0.34', tax_amount: '0.03' });
    expect(centsToAmount(expenseTotalCents(thirds))).toBe('1.11');
  });

  it('reads the amounts MySQL and a request send', () => {
    expect([amountToCents('0'), amountToCents('12.5'), amountToCents('12.50'), amountToCents(7), amountToCents(null)])
      .toEqual([0n, 1250n, 1250n, 700n, 0n]);
  });
});

it('a new gym gets the same categories migration 602 gave the existing ones', () => {
  const sql = readFileSync(join(__dirname, '..', 'infra', 'migrations', '602_expenses.js'), 'utf-8');
  const seeded = [...sql.match(/const CATEGORIES = \[([\s\S]*?)\];/)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  expect(seeded).toEqual([...DEFAULT_EXPENSE_CATEGORIES]);
});
