/**
 * #3681 — the Member card's Mandatory Products register, the pure half. The rows and their
 * statuses are the API's (`GET /members/:id/mandatory-products`, decided by
 * `api/src/domain/mandatoryProductRegister.ts`); this module decides only how a row reads and
 * where its two links go. It computes no status and no date.
 */

export type MandatoryRegisterStatus = 'active' | 'cancels_on_end_date' | 'pending' | 'expired' | 'missing';
export type CoverageKind = 'purchase' | 'recurring_line' | 'plan_line';

export interface MandatoryRegisterRow {
  product: { id: number; name: string; billing_frequency: string | null; image_url: string | null; image_thumbnail_url: string | null };
  member: { id: number; name: string; image_thumbnail_url: string | null };
  status: MandatoryRegisterStatus;
  last_renewal: string | null;
  expiry: string | null;
  purchase_id: number | null;
  billing_event_id: number | null;
  sources: CoverageKind[];
}

/** The `StatusBadge` tone of a status: Missing reads in the failed tone, the rest as themselves. */
export function mandatoryStatusTone(status: MandatoryRegisterStatus): string {
  return status === 'missing' ? 'failed' : status;
}

/**
 * #3695: the Expiry date cell's reading when the row carries no date: open-ended only while the
 * Product is Active (a Cancels at End Date row always carries its end), else nothing.
 */
export function mandatoryExpiryIsOpenEnded(row: Pick<MandatoryRegisterRow, 'status' | 'expiry'>): boolean {
  return row.expiry == null && row.status === 'active';
}

/** The `members.*` locale key of a status. */
export function mandatoryStatusKey(status: MandatoryRegisterStatus): string {
  return `mandatory_status_${status}`;
}

/** The `members.*` locale key of a coverage source. */
export function mandatorySourceKey(kind: CoverageKind): string {
  return `mandatory_source_${kind}`;
}

/** View purchase: the Purchases page narrowed to the row's purchase; null when the row has none. */
export function mandatoryPurchasePath(locale: string, row: Pick<MandatoryRegisterRow, 'purchase_id'>): string | null {
  return row.purchase_id != null ? `/${locale}/payments/purchases?id=${Number(row.purchase_id)}` : null;
}

/** View payment: the row's latest relevant Billing Event; null when there is none. */
export function mandatoryPaymentPath(locale: string, row: Pick<MandatoryRegisterRow, 'billing_event_id'>): string | null {
  return row.billing_event_id != null ? `/${locale}/payments/billing-events?id=${Number(row.billing_event_id)}` : null;
}

/** A row's stable key: one row per Product × member. */
export function mandatoryRowKey(row: Pick<MandatoryRegisterRow, 'product' | 'member'>): string {
  return `${row.product.id}:${row.member.id}`;
}
