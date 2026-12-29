/**
 * #4833 — the money of an expense line. Pure, and exact: every figure is a scaled integer, so
 * no amount goes through a float.
 *
 *   base       = quantity × unit price − discount %
 *   tax        = base × tax rate
 *   deductible = tax × deductible rate — the share of the tax the gym may deduct (100 = all of it)
 *
 * Each one is rounded to the cent, half up. The results are stored on the line as the record of
 * what the invoice said; nothing recomputes them later.
 */
export interface ExpenseLineInput {
  /** At most 3 decimals. */
  quantity: string;
  /** At most 4 decimals. */
  unit_price: string;
  /** Percentages, at most 2 decimals. */
  discount_percent: string;
  tax_rate: string;
  deductible_tax_rate: string;
}

export interface ExpenseLineAmounts {
  base_amount: string;
  tax_amount: string;
  deductible_tax_amount: string;
}

/** The largest amount `DECIMAL(12,2)` holds, in cents. */
export const MAX_AMOUNT_CENTS = 999_999_999_999n;

/** `'12.5'` at scale 2 → `1250n`. The caller has validated the text and its number of decimals. */
function scaled(value: string, scale: number): bigint {
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > scale) throw new Error(`${value} has more than ${scale} decimals`);
  return BigInt(whole + fraction.padEnd(scale, '0'));
}

const divideHalfUp = (n: bigint, d: bigint): bigint => (n * 2n + d) / (d * 2n);

/** A non-negative amount (as MySQL returns a DECIMAL, or as a validated request sends it) in cents. */
export const amountToCents = (value: string | number | null | undefined): bigint => scaled(String(value ?? '0'), 2);

export const centsToAmount = (cents: bigint): string => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;

export function expenseLineAmounts(line: ExpenseLineInput): ExpenseLineAmounts {
  // quantity (3) × price (4) × percentage (2) carries 9 decimals, and the percentage divides by 100.
  const gross = scaled(line.quantity, 3) * scaled(line.unit_price, 4) * (10_000n - scaled(line.discount_percent, 2));
  const base = divideHalfUp(gross, 1_000_000_000n);
  const tax = divideHalfUp(base * scaled(line.tax_rate, 2), 10_000n);
  const deductible = divideHalfUp(tax * scaled(line.deductible_tax_rate, 2), 10_000n);
  return {
    base_amount: centsToAmount(base),
    tax_amount: centsToAmount(tax),
    deductible_tax_amount: centsToAmount(deductible),
  };
}

/** What a set of lines adds up to, tax included, in cents. */
export function expenseTotalCents(lines: readonly Pick<ExpenseLineAmounts, 'base_amount' | 'tax_amount'>[]): bigint {
  return lines.reduce((sum, l) => sum + amountToCents(l.base_amount) + amountToCents(l.tax_amount), 0n);
}
