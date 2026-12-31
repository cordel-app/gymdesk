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
//
// #3695 adds the source's own **scheduled end** (`ends_on`): a plan cancelling at its End
// Date, a recurring line ended at its paid-through day, a cancelled one-time purchase. A cell
// whose every covering source has one reads **Cancels at End Date** (`cancels_on_end_date`,
// the plan lifecycle's own word) with the latest of those ends as its expiry; one covering
// source that runs on keeps it Active, so a second coverage source is never cut short. Once the
// end passes the source is no longer current and the cell is Expired at that date. Nothing is
// stored: the status follows the lifecycle on every read.
//
// #4875: a source whose start date is ahead is **upcoming**. It does not cover the member yet and
// it has not lapsed either, so a member with nothing covering them today reads **Pending** while
// one is ahead, whatever ended before it. A current source left unpaid is still Expired.
//
// #3695 stage 2: a **paid** Product a plan includes follows its own entitlement term, never an
// earlier plan end (`planLineCoverage()`). A recurring one is covered through the end of the
// term its latest successful payment bought (`computeValidUntil()`, #1693's inclusive rule, or
// the paid period's own end when later); a Once one, once paid, has no term and does not end
// because its plan does.

import type { UnpaidMandatoryStatus } from './homeDashboard';
import { computeValidUntil } from './productValidity';

export type MandatoryRegisterStatus = 'active' | 'cancels_on_end_date' | 'pending' | 'expired' | 'missing';

/** A status under which the member holds the Product today (Active, or Active until its end). */
export function isCoveredRegisterStatus(status: MandatoryRegisterStatus): boolean {
  return status === 'active' || status === 'cancels_on_end_date';
}
export type CoverageKind = 'purchase' | 'recurring_line' | 'plan_line';

export interface CoverageSource {
  kind: CoverageKind;
  /** The source still gives the Product today (not ended, not past its validity). */
  current: boolean;
  /** #4875: the source has not begun (its start date is after today) and still will. Never `current`. */
  upcoming: boolean;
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
  /**
   * #3695: the source's scheduled end, the last day it gives the Product (a plan cancelling or
   * cancelled at its End Date, a recurring line with an end date, a cancelled purchase's
   * validity); null while the source runs on.
   */
  ends_on: string | null;
}

/** Through when a source gives the Product: its scheduled end, else its paid expiry (null = open). */
const sourceEnd = (s: CoverageSource): string | null => s.ends_on ?? s.expiry;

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
  /**
   * #3681 stage 2: why an Expired cell is not covered when a current source of it is unpaid
   * (`unpaidMandatoryStatus()`'s status of that source); null otherwise. Home shows it.
   */
  payment_status: UnpaidMandatoryStatus | null;
}

const maxDate = (a: string | null, b: string | null): string | null =>
  a == null ? b : b == null ? a : (a > b ? a : b);

/** A source covers the member today: it is current and nothing of it is due unpaid. */
export function sourceCovers(s: CoverageSource): boolean {
  return s.current && s.unpaid == null;
}

/** What a plan line's coverage source needs to decide how long it gives the Product. */
export interface PlanLineCoverageInput {
  /** The assignment entitles today and has started. */
  plan_current: boolean;
  /** The assignment has started (`starts_at <= today`). */
  plan_started: boolean;
  /** The plan's scheduled end (cancelling, cancelled or expired), `YYYY-MM-DD`; null while it runs on. */
  plan_ends_on: string | null;
  /** The Product's own Billing Frequency and validity (`products`). */
  billing_frequency: string | null;
  validity_days: number | null;
  /** The latest successful payment of the Product on this plan (the start of the period it paid). */
  last_renewal: string | null;
  /** The latest paid period's own end, when the Billing Event line recorded one. */
  paid_period_end: string | null;
}

/**
 * #3695 stage 2: whether a plan-included Product covers its member today and through when.
 * Unpaid: the plan alone decides (its entitlement and its end). Paid and Once (no term, by
 * frequency or validity): covered for good, whatever the plan does. Paid and recurring: covered
 * through the later of the plan's end and the end of the Product's own paid term. Pure.
 */
export function planLineCoverage(input: PlanLineCoverageInput, today: string): {
  current: boolean; expiry: string | null; ends_on: string | null;
} {
  if (input.last_renewal == null) {
    return { current: input.plan_current, expiry: input.paid_period_end, ends_on: input.plan_ends_on };
  }
  const ownTerm = computeValidUntil({
    purchasedOn: input.last_renewal, validityDays: input.validity_days, billingFrequency: input.billing_frequency,
  });
  if (ownTerm == null) return { current: input.plan_started, expiry: null, ends_on: null };
  const termEnd = maxDate(ownTerm, input.paid_period_end);
  if (input.plan_ends_on == null) return { current: input.plan_current, expiry: termEnd, ends_on: null };
  const end = maxDate(input.plan_ends_on, termEnd) as string;
  return { current: input.plan_started && today <= end, expiry: termEnd, ends_on: end };
}

/** One register cell from every coverage source of one Product for one member. Pure. */
export function registerCell(sources: readonly CoverageSource[]): RegisterCell {
  if (sources.length === 0) {
    return {
      status: 'missing', last_renewal: null, expiry: null, purchase_id: null, billing_event_id: null,
      sources: [], payment_status: null,
    };
  }
  const covering = sources.filter(sourceCovers);
  const unpaidSource = covering.length === 0 ? sources.find((s) => s.current && s.unpaid != null) : undefined;
  const upcoming = covering.length === 0 && !unpaidSource ? sources.filter((s) => s.upcoming) : [];
  const status: MandatoryRegisterStatus = upcoming.length > 0 ? 'pending'
    : covering.length === 0 ? 'expired'
    : covering.every((c) => c.ends_on != null) ? 'cancels_on_end_date' : 'active';

  const lastRenewal = sources.reduce<string | null>((acc, s) => maxDate(acc, s.last_renewal), null);
  // The coverage the row is about: what covers the member today, else (Pending) what is ahead.
  const shown = covering.length > 0 ? covering : upcoming;
  // It lasts as long as its longest source, and a source with no end makes it open-ended.
  // Expired: the last date any source reached.
  const expiry = shown.length > 0
    ? (shown.some((c) => sourceEnd(c) == null) ? null : shown.reduce<string | null>((acc, c) => maxDate(acc, sourceEnd(c)), null))
    : sources.reduce<string | null>((acc, s) => maxDate(acc, sourceEnd(s)), null);

  // The purchase of the coverage shown: the earliest shown source that recorded one,
  // else (Expired) the most recent source that did.
  const withPurchase = (list: readonly CoverageSource[]) => list.filter((s) => s.purchase_id != null);
  const byStart = (a: CoverageSource, b: CoverageSource) => String(a.started_on ?? '').localeCompare(String(b.started_on ?? ''));
  const purchaseSource = shown.length > 0
    ? [...withPurchase(shown)].sort(byStart)[0]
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
    payment_status: unpaidSource?.unpaid ?? null,
  };
}

export interface RegisterProduct { id: number; name: string }
export interface RegisterMember {
  id: number;
  name: string;
  /** #3699: the member's 256 × 256 photo, when the loader read it (Home's card shows it). */
  image_thumbnail_url?: string | null;
}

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

/** Whether a member is up to date: every Mandatory Product of theirs is covered today. Pure. */
export function memberUpToDate(rows: readonly Pick<RegisterRow, 'status' | 'member'>[], memberId: number): boolean {
  return rows.filter((r) => r.member.id === memberId).every((r) => isCoveredRegisterStatus(r.status));
}

export interface OutOfDateProduct {
  product_id: number;
  product_name: string;
  status: 'pending' | 'expired' | 'missing';
  payment_status: UnpaidMandatoryStatus | null;
}

export interface OutOfDateMember {
  member_id: number;
  name: string;
  /** #3699: the member's thumbnail, carried from the register's member; null when none. */
  image_thumbnail_url: string | null;
  products: OutOfDateProduct[];
}

/**
 * #3681 stage 2: the members a register reports as not up to date (any Mandatory Product
 * Missing, Expired or, since #4875, Pending: not covered today), each with those Products in the
 * register's own order. A member with an Expired Product leads one with none (a lapse is news, a
 * never-held or not yet started Product is a standing state), then by name and id. Decides nothing the register did not. Pure.
 */
export function outOfDateMembers(rows: readonly RegisterRow[]): OutOfDateMember[] {
  const byMember = new Map<number, OutOfDateMember>();
  for (const r of rows) {
    if (isCoveredRegisterStatus(r.status)) continue;
    const m = byMember.get(r.member.id) ?? {
      member_id: r.member.id, name: r.member.name, image_thumbnail_url: r.member.image_thumbnail_url ?? null, products: [],
    };
    m.products.push({ product_id: r.product.id, product_name: r.product.name, status: r.status as OutOfDateProduct['status'], payment_status: r.payment_status });
    byMember.set(r.member.id, m);
  }
  const hasExpired = (m: OutOfDateMember) => m.products.some((p) => p.status === 'expired');
  return [...byMember.values()].sort((a, b) =>
    Number(hasExpired(b)) - Number(hasExpired(a)) || a.name.localeCompare(b.name) || a.member_id - b.member_id);
}
