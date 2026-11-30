// #3681 — the family-wide **Mandatory Products register**: one row per Product
// the gym marked Mandatory in its own catalogue (`products.mandatory`, #832) ×
// every live member of the family, with the member's coverage status.
//
// This module is the pure half and the one place the status is decided; the SQL
// half (`api/mandatory-product-register.ts`) only gathers each member's
// *coverage sources* for each Product and hands them here. Nothing is stored.
//
// A coverage source is anything that gave the member the Product, read from the
// records billing already keeps (never a new one):
//
//  - `purchase`       a paid one-time purchase (`product_{oneoff,session}_snapshots`),
//                     held by its `assigned_member_id`, else its buyer;
//  - `recurring_line` a recurring Product line of a committed Product Set,
//                     held by its `assigned_member_id`, else the set's owner;
//  - `plan_line`      a line a Membership Plan includes, held by the line's own
//                     member (#2657 split), else the plan's beneficiaries.
//
// Three answers are the rule rather than the implementation:
//
//  - **Missing is the absence of a source.** The rows are the cross product of
//    the Mandatory Products and the family, never the purchase history, so a
//    family that bought nothing reads Missing everywhere.
//  - **Active is a current source with nothing due unpaid.** A source that has
//    ended, or one with a due obligation for the Product that is failed,
//    pending or overdue (`unpaidMandatoryStatus()`, the Home card's own rule),
//    does not cover the member; a member whose sources all fail that reads
//    Expired. An unpaid or failed renewal is never Active.
//  - **The dates are only successful payments.** Last renewal is the latest
//    paid or waived event of the Product for the source; a failed or pending
//    attempt never is one. The expiry is the latest paid period end (a
//    purchase's own `valid_until`); a current source with no end is open-ended.

import type { UnpaidMandatoryStatus } from './homeDashboard';

export type MandatoryRegisterStatus = 'active' | 'expired' | 'missing';
export type CoverageKind = 'purchase' | 'recurring_line' | 'plan_line';

export interface CoverageSource {
  kind: CoverageKind;
  /** The source still gives the Product today (not ended, not past its validity). */
  current: boolean;
  /** A due obligation of the Product on this source is not paid (`unpaidMandatoryStatus()`). */
  unpaid: UnpaidMandatoryStatus | null;
  /** When the source began (a purchase's date, a line's or plan's start), `YYYY-MM-DD`. */
  started_on: string | null;
  /** The cart (`purchases.id`) that contracted the source, when it recorded one. */
  purchase_id: number | null;
  /** The latest successful payment of the Product for this source, `YYYY-MM-DD`. */
  last_renewal: string | null;
  /** Through when the paid coverage lasts, `YYYY-MM-DD`; null when open-ended or never paid. */
  expiry: string | null;
  /** The latest Billing Event of the Product for this source (any outcome), and its date. */
  latest_event: { id: number; date: string } | null;
}

export interface RegisterCell {
  status: MandatoryRegisterStatus;
  last_renewal: string | null;
  expiry: string | null;
  /** The purchase that contracted the coverage shown; null for Missing or when none was recorded. */
  purchase_id: number | null;
  /** The latest relevant Billing Event; null when there is none. */
  billing_event_id: number | null;
  /** The kinds of source the member holds the Product through (for Details). */
  sources: CoverageKind[];
}

const maxDate = (a: string | null, b: string | null): string | null =>
  a == null ? b : b == null ? a : (a > b ? a : b);

/** A source covers the member today: it is current and nothing of it is due unpaid. */
export function sourceCovers(s: CoverageSource): boolean {
  return s.current && s.unpaid == null;
}

/** One register cell from every coverage source of one Product for one member. Pure. */
export function registerCell(sources: readonly CoverageSource[]): RegisterCell {
  if (sources.length === 0) {
    return { status: 'missing', last_renewal: null, expiry: null, purchase_id: null, billing_event_id: null, sources: [] };
  }
  const covering = sources.filter(sourceCovers);
  const status: MandatoryRegisterStatus = covering.length > 0 ? 'active' : 'expired';

  const lastRenewal = sources.reduce<string | null>((acc, s) => maxDate(acc, s.last_renewal), null);
  // Active: the coverage lasts as long as its longest covering source, and a covering source
  // with no end makes it open-ended. Expired: the last date the paid coverage reached.
  const expiry = status === 'active'
    ? (covering.some((s) => s.expiry == null) ? null : covering.reduce<string | null>((acc, s) => maxDate(acc, s.expiry), null))
    : sources.reduce<string | null>((acc, s) => maxDate(acc, s.expiry), null);

  // The purchase of the coverage shown: the earliest covering source that recorded one,
  // else (Expired) the most recent source that did.
  const withPurchase = (list: readonly CoverageSource[]) => list.filter((s) => s.purchase_id != null);
  const byStart = (a: CoverageSource, b: CoverageSource) => String(a.started_on ?? '').localeCompare(String(b.started_on ?? ''));
  const purchaseSource = status === 'active'
    ? [...withPurchase(covering)].sort(byStart)[0]
    : [...withPurchase(sources)].sort(byStart).reverse()[0];

  let latest: { id: number; date: string } | null = null;
  for (const s of sources) {
    const e = s.latest_event;
    if (!e) continue;
    if (!latest || e.date > latest.date || (e.date === latest.date && e.id > latest.id)) latest = e;
  }

  const kinds = [...new Set(sources.map((s) => s.kind))];
  return {
    status,
    last_renewal: lastRenewal,
    expiry,
    purchase_id: purchaseSource?.purchase_id ?? null,
    billing_event_id: latest?.id ?? null,
    sources: kinds,
  };
}

export interface RegisterProduct { id: number; name: string }
export interface RegisterMember { id: number; name: string }

export interface RegisterRow<P extends RegisterProduct = RegisterProduct, M extends RegisterMember = RegisterMember>
  extends RegisterCell {
  product: P;
  member: M;
}

/**
 * The whole register: exactly one row per Product × member, sorted by Product name, then
 * member name, ties broken by id so the order is stable. `sourcesOf` answers the sources of one
 * pair (none for a member who never held it). Pure.
 */
export function buildRegister<P extends RegisterProduct, M extends RegisterMember>(
  products: readonly P[], members: readonly M[],
  sourcesOf: (productId: number, memberId: number) => readonly CoverageSource[],
): RegisterRow<P, M>[] {
  const ps = [...products].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const ms = [...members].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const rows: RegisterRow<P, M>[] = [];
  for (const p of ps) {
    for (const m of ms) rows.push({ product: p, member: m, ...registerCell(sourcesOf(p.id, m.id)) });
  }
  return rows;
}

/** Whether a member is up to date: every Mandatory Product of theirs is Active. Pure. */
export function memberUpToDate(rows: readonly Pick<RegisterRow, 'status' | 'member'>[], memberId: number): boolean {
  return rows.filter((r) => r.member.id === memberId).every((r) => r.status === 'active');
}
