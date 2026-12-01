/**
 * #3694 — which figure a benefit price cell of the Assigned Plan grid puts
 * first, and what it says underneath.
 *
 * The Assigned Membership Plan view used to quote the unit price prominently and
 * the line total below it in muted text, so a quantity-10 Session Benefit at
 * €50.00 read as if €50.00 were the charge. There the line total is the primary
 * value and the secondary line is the multiplication that produced it.
 *
 * Presentation only: both figures are the server's (#916, #817), and nothing
 * here prices anything. The one comparison it makes is whether the server's unit
 * price times the quantity *is* the server's line total, to the cent — a
 * treatment that acts on the whole line (a Promotion's fixed discount or fixed
 * price) makes them differ, and a breakdown that does not add up would be a
 * false sentence. Such a line keeps its total first and names its unit price
 * instead of a multiplication.
 */

export type BenefitPriceSecondary =
  /** `10 × €50.00` — the quantity and the column's own per-unit amount. */
  | { kind: 'breakdown'; quantity: number; unit: number }
  /** `Unit price €50.00` — when the line total is not quantity × unit. */
  | { kind: 'unit'; unit: number };

export interface BenefitPriceDisplay {
  /** The figure the cell shows prominently; `null` reads `—`. */
  primary: number | null;
  secondary: BenefitPriceSecondary | null;
}

function cents(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * The Assigned Plan grid's answer. A row with quantity 1 (or no line total, as
 * the Membership Fee rows and the access rows report) keeps the compact
 * single figure — no `1 × €50.00` restating the value above it.
 */
export function assignedBenefitPriceDisplay(
  unit: number | null | undefined,
  line: number | null | undefined,
  quantity: number | string | null | undefined,
): BenefitPriceDisplay {
  if (unit == null) return { primary: null, secondary: null };
  const qty = Number(quantity);
  if (line == null || !Number.isFinite(qty) || qty <= 1) {
    return { primary: unit, secondary: null };
  }
  const adds = Number.isInteger(qty) && cents(unit) * qty === cents(line);
  return {
    primary: line,
    secondary: adds ? { kind: 'breakdown', quantity: qty, unit } : { kind: 'unit', unit },
  };
}
