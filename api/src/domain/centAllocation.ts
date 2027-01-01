/**
 * Spreads `totalCents` over `weights` in proportion to them, to the cent: each share is
 * rounded down and the cents left go to the largest remainders (the first one on a tie), so
 * the shares always add up to the total. All zero when the weights add up to nothing.
 *
 * The one proportional split of a collected or refunded amount over a Billing Event's lines:
 * a refund's rectifying invoice (#3298 stage 4) and the Payments Dashboard (#4912).
 */
export function spreadCents(weights: readonly number[], totalCents: number): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum === 0) return weights.map(() => 0);
  const shares = weights.map((w, i) => {
    const exact = (w * totalCents) / sum;
    return { i, cents: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = totalCents - shares.reduce((s, x) => s + x.cents, 0);
  for (const x of [...shares].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
    if (left <= 0) break;
    x.cents += 1; left -= 1;
  }
  return shares.map((x) => x.cents);
}
