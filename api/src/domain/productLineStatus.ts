/**
 * #2781 — the status of one recurring Product line as the Members App's
 * *My Products* card shows it. It is the line's own state, never the Product
 * Set's status read off as the status of every Product in it:
 *
 * - a line this version **added** while the version is still in the cart or
 *   awaiting its first payment has not been contracted yet, so it reads `in_cart`
 *   / `pending_payment` — the same status a Membership Plan in the cart reads on
 *   that card (#2663, #2949 stage 3); a line in the cart never reads `draft`
 *   (#4575);
 * - a line carrying an end date has been removed and runs to its last paid day
 *   (#1914), so it reads `cancels_on_end_date`, the plans' own word (#2659);
 * - a contracted line whose start date is still ahead reads `pending`, worded *Future activation*
 *   (#4848);
 * - anything else is `active`.
 *
 * Every value is a key of the Members App's existing `membership.status` map,
 * so no new wording is introduced.
 */
export type ProductLineStatus = 'in_cart' | 'pending_payment' | 'cancels_on_end_date' | 'pending' | 'active';

export function productLineStatus(input: {
  setStatus: string;
  change: 'added' | 'inherited';
  /** The line's end date (YYYY-MM-DD), or null when it has none. */
  endsAt: string | null;
  /** The line's start date (YYYY-MM-DD), or null. */
  startsAt: string | null;
  /** Today's date (YYYY-MM-DD), in the same calendar as the two dates above. */
  today: string;
}): ProductLineStatus {
  if (input.change === 'added' && input.setStatus === 'in_cart') return 'in_cart';
  if (input.change === 'added' && input.setStatus === 'pending_payment') return 'pending_payment';
  if (input.endsAt != null) return 'cancels_on_end_date';
  if (input.startsAt != null && input.startsAt > input.today) return 'pending';
  return 'active';
}
