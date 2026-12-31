// #3681 — the SQL half of the family-wide Mandatory Products register. It reads the
// gym's Mandatory Products (`products.mandatory`, #832: the catalogue's own flag and
// nothing a Plan or a Promotion says), the live members of the family and every
// coverage source each member holds a Mandatory Product through, and hands them to
// `domain/mandatoryProductRegister.ts`, which decides every status. Nothing is
// written. One query per source kind for the whole family, never one per row.

import { db } from '../infra/db';
import { familyWalletOf, inList } from './family-wallet';
import { purchaseSnapshotsSql, purchaseSnapshotParams } from './purchase-snapshots';
import { PLAN_LINE_TABLE } from './plan-snapshot-lines';
import { entitledAssignmentSql, isCancelledAssignmentStatus } from '../domain/assignmentStatus';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { unpaidMandatoryStatus } from '../domain/homeDashboard';
import { purchaseValidityState } from '../domain/productValidity';
import {
  buildRegister, planLineCoverage, type CoverageKind, type CoverageSource, type RegisterRow,
} from '../domain/mandatoryProductRegister';
import { productDisplayName, productNameSql } from '../domain/productDisplayName';
import { toMemberPreferredLocale } from '../domain/memberPreferredLocale';

export interface RegisterProductInfo {
  id: number; name: string; billing_frequency: string | null; validity_days: number | null;
  image_url: string | null; image_thumbnail_url: string | null;
}
export interface RegisterMemberInfo { id: number; name: string; image_thumbnail_url: string | null }
export type MandatoryRegisterRow = RegisterRow<RegisterProductInfo, RegisterMemberInfo>;

const dateOnly = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : null;
};

/** One Billing Event line of a Mandatory Product, as the source queries return it. */
interface EventLineRow {
  event_id: number; event_type: string; status: string | null; billing_date: unknown; created_at: unknown;
  cancelled: number; amount: unknown;
  period_start: unknown; period_end: unknown; event_purchase_id: number | null;
}

/** The common Billing Event columns of a source query (`be` the event, `bel` its line of the Product). */
const EVENT_COLUMNS = `
  be.id AS event_id, be.event_type, be.status, be.billing_date, be.created_at,
  (be.cancelled_at IS NOT NULL) AS cancelled, be.purchase_id AS event_purchase_id,
  bel.amount, bel.period_start, bel.period_end`;

/**
 * Folds a source's Billing Event lines into what the register needs: whether a due obligation
 * of the Product is unpaid (`unpaidMandatoryStatus()`, only a line with an amount owes anything),
 * the latest successful payment and the paid coverage's end, and the latest event of any outcome.
 */
function foldEvents(lines: readonly EventLineRow[], today: string) {
  let unpaid: CoverageSource['unpaid'] = null;
  let lastRenewal: string | null = null;
  let expiry: string | null = null;
  let latest: { id: number; date: string } | null = null;
  let firstPurchase: { id: number; date: string } | null = null;
  for (const l of lines) {
    const cancelled = Number(l.cancelled) === 1;
    const date = dateOnly(l.billing_date) ?? dateOnly(l.created_at) ?? '';
    if (!cancelled && (!latest || date > latest.date || (date === latest.date && Number(l.event_id) > latest.id))) {
      latest = { id: Number(l.event_id), date };
    }
    if (l.event_purchase_id != null && (!firstPurchase || date < firstPurchase.date)) {
      firstPurchase = { id: Number(l.event_purchase_id), date };
    }
    if (cancelled) continue;
    if (Number(l.amount) > 0) {
      const u = unpaidMandatoryStatus({
        event_type: l.event_type, status: l.status, billing_date: l.billing_date as any,
      }, today);
      if (u) { unpaid = u; continue; }
    }
    // #3816 stage 4: covered by a paid or waived event, read from its persisted status.
    if (l.status !== 'paid' && l.status !== 'waived') continue;
    const renewed = dateOnly(l.period_start) ?? date;
    if (!lastRenewal || renewed > lastRenewal) lastRenewal = renewed;
    const end = dateOnly(l.period_end);
    if (end && (!expiry || end > expiry)) expiry = end;
  }
  return { unpaid, lastRenewal, expiry, latest, firstPurchaseId: firstPurchase?.id ?? null };
}

/**
 * The register of the family `memberId` belongs to (its live members). The same rows whichever
 * member of the family is asked about. Answers `null` for a member that is not the gym's.
 */
export async function loadMandatoryProductRegister(
  gymId: string, memberId: number, viewerLocale: string | null = null,
): Promise<MandatoryRegisterRow[] | null> {
  const { rows: self } = await db.query<{ id: number }>(
    'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId]);
  if (self.length === 0) return null;
  const wallet = await familyWalletOf(db, gymId, memberId);
  const { rows: memberRows } = await db.query<any>(
    `SELECT id, name, image_thumbnail_url, preferred_locale FROM members
      WHERE gym_id = ? AND deleted_at IS NULL AND id IN ${inList(wallet.memberIds)}`,
    [gymId, ...wallet.memberIds],
  );
  return loadRegisterFor(gymId, memberRows, true, viewerLocale);
}

/**
 * #3681 stage 2: the register of every live member of the gym at once — the union of every
 * family's register, since each member's cells depend only on that member's own sources. Home's
 * "Members without mandatory product" card reads it, so the card and the Products tab cannot
 * disagree. One query per source kind for the whole gym; the sources are not narrowed by member.
 */
export async function loadGymMandatoryProductRegister(
  gymId: string, viewerLocale: string | null = null,
): Promise<MandatoryRegisterRow[]> {
  const { rows: memberRows } = await db.query<any>(
    'SELECT id, name, image_thumbnail_url, preferred_locale FROM members WHERE gym_id = ? AND deleted_at IS NULL', [gymId]);
  return loadRegisterFor(gymId, memberRows, false, viewerLocale);
}

/**
 * The register for `memberRows`; `narrow` filters the source queries to those members.
 *
 * #4578: each row names its Product in **that row's Member's** language — the member's
 * `preferred_locale`, else the viewer's (`viewerLocale`, the staff member's request language),
 * else the Product's fallback name (`productDisplayName()`: English, then the first translation
 * holding a value). So one family's register, and Home's card, can show one Product under a
 * different name per member. Only the name is localized; ids, statuses and order are not.
 */
async function loadRegisterFor(
  gymId: string, memberRows: any[], narrow: boolean, viewerLocale: string | null,
): Promise<MandatoryRegisterRow[]> {
  const { rows: productRows } = await db.query<any>(
    `SELECT id, ${productNameSql('products')} AS name, billing_frequency, validity_days, image_url, image_thumbnail_url
       FROM products
      WHERE gym_id = ? AND mandatory = 1 AND status = 'active' AND deleted_at IS NULL`,
    [gymId],
  );
  const products: RegisterProductInfo[] = productRows.map((r) => ({
    id: Number(r.id), name: r.name, billing_frequency: r.billing_frequency ?? null,
    validity_days: r.validity_days == null ? null : Number(r.validity_days),
    image_url: r.image_url ?? null, image_thumbnail_url: r.image_thumbnail_url ?? null,
  }));
  const members: RegisterMemberInfo[] = memberRows.map((r) => ({
    id: Number(r.id), name: r.name, image_thumbnail_url: r.image_thumbnail_url ?? null,
  }));
  if (products.length === 0 || members.length === 0) return [];

  const productIds = products.map((p) => p.id);
  const memberIds = narrow ? members.map((m) => m.id) : null;
  const family = new Set(members.map((m) => m.id));
  const today = new Date().toISOString().slice(0, 10);
  const sources = new Map<string, CoverageSource[]>();
  const add = (productId: number, holderId: number, s: CoverageSource) => {
    if (!family.has(holderId)) return;
    const key = `${productId}:${holderId}`;
    const list = sources.get(key) ?? [];
    list.push(s);
    sources.set(key, list);
  };

  await loadPurchaseSources(gymId, productIds, memberIds, today, add);
  await loadRecurringLineSources(gymId, productIds, memberIds, today, add);
  await loadPlanLineSources(gymId, new Map(products.map((p) => [p.id, p])), memberIds, today, add);

  const rows = buildRegister(products, members, (p, m) => sources.get(`${p}:${m}`) ?? []);
  return localizeRegisterProductNames(rows, memberRows, productIds, viewerLocale);
}

/** #4578: every row's Product named in its Member's language (see `loadRegisterFor()`). */
async function localizeRegisterProductNames(
  rows: MandatoryRegisterRow[], memberRows: any[], productIds: number[], viewerLocale: string | null,
): Promise<MandatoryRegisterRow[]> {
  const { rows: tr } = await db.query<{ product_id: number; locale: string; name: string | null }>(
    `SELECT product_id, locale, name FROM product_translations WHERE product_id IN ${inList(productIds)}`,
    productIds,
  );
  const translations = new Map<number, Record<string, string | null>>();
  for (const t of tr) {
    const m = translations.get(Number(t.product_id)) ?? {};
    m[t.locale] = t.name;
    translations.set(Number(t.product_id), m);
  }
  const localeOf = new Map<number, string | null>(memberRows.map((r) => [
    Number(r.id), toMemberPreferredLocale(r.preferred_locale) ?? viewerLocale,
  ]));
  // One object per (Product, language), so rows of one language share their Product.
  const named = new Map<string, RegisterProductInfo>();
  return rows.map((r) => {
    const locale = localeOf.get(r.member.id) ?? null;
    const key = `${r.product.id}:${locale ?? ''}`;
    let product = named.get(key);
    if (!product) {
      const name = productDisplayName(r.product.name, translations.get(r.product.id) ?? {}, locale) ?? r.product.name;
      product = { ...r.product, name };
      named.set(key, product);
    }
    return { ...r, product };
  });
}

/**
 * `expr IN (…members)` with its params, or no condition at all when `memberIds` is null (the whole
 * gym). Never an empty IN list: a family always holds its member.
 */
function memberIn(expr: string, memberIds: number[] | null): { sql: string; params: number[] } {
  return memberIds == null ? { sql: 'TRUE', params: [] } : { sql: `${expr} IN ${inList(memberIds)}`, params: memberIds };
}

type Add = (productId: number, holderId: number, s: CoverageSource) => void;

/**
 * Paid one-time purchases of a Mandatory Product, held by the member they were bought for. A
 * purchase still awaiting payment, in a cart or whose payment never completed (`cancelled`) has
 * contracted nothing, so it is no source. Current while `purchaseValidityState()` says so; its
 * renewal is the purchase date and its expiry the purchase's own `valid_until` (#1693).
 */
async function loadPurchaseSources(gymId: string, productIds: number[], memberIds: number[] | null, today: string, add: Add) {
  const holder = memberIn('COALESCE(assigned_member_id, member_id)', memberIds);
  const predicate = `gym_id = ? AND status = 'active' AND product_id IN ${inList(productIds)}
    AND ${holder.sql}`;
  const params = [gymId, ...productIds, ...holder.params];
  const { rows } = await db.query<any>(
    `SELECT mp.id, mp.product_id, COALESCE(mp.assigned_member_id, mp.member_id) AS holder_id,
            mp.status, mp.purchased_at, mp.created_at, mp.valid_until, mp.cancelled_on, mp.purchase_id,
            pr.billing_event_id
       FROM ${purchaseSnapshotsSql(predicate)} mp
       LEFT JOIN payment_requests pr ON pr.id = mp.payment_request_id AND pr.gym_id = mp.gym_id`,
    purchaseSnapshotParams(params),
  );
  const eventIds = [...new Set(rows.map((r) => r.billing_event_id).filter((v) => v != null).map(Number))];
  const eventDates = new Map<number, string>();
  if (eventIds.length > 0) {
    const { rows: evs } = await db.query<any>(
      `SELECT id, billing_date, created_at FROM billing_events WHERE gym_id = ? AND id IN ${inList(eventIds)}`,
      [gymId, ...eventIds],
    );
    for (const e of evs) eventDates.set(Number(e.id), dateOnly(e.billing_date) ?? dateOnly(e.created_at) ?? '');
  }
  for (const r of rows) {
    const validUntil = dateOnly(r.valid_until);
    const state = purchaseValidityState({ status: r.status, valid_until: validUntil, cancelled_on: dateOnly(r.cancelled_on) }, today);
    const purchased = dateOnly(r.purchased_at) ?? dateOnly(r.created_at);
    const eventId = r.billing_event_id == null ? null : Number(r.billing_event_id);
    add(Number(r.product_id), Number(r.holder_id), {
      kind: 'purchase' as CoverageKind,
      current: state === 'active' || state === 'cancelled',
      upcoming: false, // a one-time purchase starts the day it is bought
      unpaid: null,
      started_on: purchased,
      purchase_id: r.purchase_id == null ? null : Number(r.purchase_id),
      last_renewal: purchased,
      expiry: validUntil,
      latest_event: eventId == null ? null : { id: eventId, date: eventDates.get(eventId) ?? purchased ?? '' },
      // #3695: a cancelled purchase gives the Product through its paid validity, else to the
      // day it was cancelled (#1693); an uncancelled one's validity is its ordinary expiry.
      ends_on: r.cancelled_on == null ? null : (validUntil ?? dateOnly(r.cancelled_on)),
    });
  }
}

/**
 * Recurring Product lines of a committed Product Set (Active, or superseded history) of a family
 * member, one source per line across its versions (`line_ref`, #1865). Held by the line's
 * `assigned_member_id`, else the set's owner. Current while a version of the line is on the
 * owner's Active set, has started and has not ended; its events are those of every set linking a
 * version of the line, with a line for the Product. #4875: a line that starts after today is
 * *upcoming*, on the Active set or on one awaiting its first payment. The latter is a source of its
 * own (`awaiting`), so an unpaid new version never changes what the committed line says, and it is
 * no source at all once its start date arrives unpaid.
 */
async function loadRecurringLineSources(gymId: string, productIds: number[], memberIds: number[] | null, today: string, add: Add) {
  const holder = memberIn('COALESCE(s.assigned_member_id, ps.owner_member_id)', memberIds);
  const { rows: lines } = await db.query<any>(
    `SELECT COALESCE(s.line_ref, s.id) AS line_key, s.product_id,
            COALESCE(s.assigned_member_id, ps.owner_member_id) AS holder_id,
            MIN(s.starts_at) AS started_on, MIN(s.purchase_id) AS purchase_id,
            MAX(ps.status = 'active' AND (s.starts_at IS NULL OR s.starts_at <= ?)
                AND (s.ends_at IS NULL OR s.ends_at >= ?)) AS current_flag,
            MAX(ps.status IN ('active', 'pending_payment') AND s.starts_at > ?
                AND (s.ends_at IS NULL OR s.ends_at >= s.starts_at)) AS upcoming_flag,
            (ps.status = 'pending_payment') AS awaiting,
            SUBSTRING_INDEX(GROUP_CONCAT(COALESCE(DATE_FORMAT(s.ends_at, '%Y-%m-%d'), '')
              ORDER BY ps.id DESC SEPARATOR ','), ',', 1) AS latest_ends_on
       FROM product_periodical_snapshots s
       JOIN product_set_periodical_snapshots lnk ON lnk.product_periodical_snapshot_id = s.id
       JOIN product_sets ps ON ps.id = lnk.product_set_id AND ps.gym_id = s.gym_id
      WHERE s.gym_id = ? AND s.source_id IS NOT NULL 
        AND (ps.status IN ('active', 'superseded') OR (ps.status = 'pending_payment' AND s.starts_at > ?))
        AND s.product_id IN ${inList(productIds)}
        AND ${holder.sql}
      GROUP BY COALESCE(s.line_ref, s.id), s.product_id, COALESCE(s.assigned_member_id, ps.owner_member_id), awaiting`,
    [today, today, today, gymId, today, ...productIds, ...holder.params],
  );
  if (lines.length === 0) return;
  const lineKeys = [...new Set(lines.map((l) => Number(l.line_key)))];
  const { rows: events } = await db.query<any>(
    `SELECT DISTINCT COALESCE(s.line_ref, s.id) AS line_key, s.product_id, ${EVENT_COLUMNS}
       FROM product_periodical_snapshots s
       JOIN product_set_periodical_snapshots lnk ON lnk.product_periodical_snapshot_id = s.id
       JOIN billing_events be ON be.product_set_id = lnk.product_set_id AND be.gym_id = s.gym_id
       JOIN billing_event_lines bel ON bel.billing_event_id = be.id AND bel.product_id = s.product_id
      WHERE s.gym_id = ? AND COALESCE(s.line_ref, s.id) IN ${inList(lineKeys)}`,
    [gymId, ...lineKeys],
  );
  const byLine = new Map<string, EventLineRow[]>();
  for (const e of events) {
    const k = `${e.line_key}:${e.product_id}`;
    const list = byLine.get(k) ?? [];
    list.push(e);
    byLine.set(k, list);
  }
  for (const l of lines) {
    const folded = foldEvents(byLine.get(`${l.line_key}:${l.product_id}`) ?? [], today);
    add(Number(l.product_id), Number(l.holder_id), {
      kind: 'recurring_line',
      current: Number(l.current_flag) === 1,
      upcoming: Number(l.current_flag) !== 1 && Number(l.upcoming_flag) === 1,
      unpaid: folded.unpaid,
      started_on: dateOnly(l.started_on),
      purchase_id: l.purchase_id != null ? Number(l.purchase_id) : folded.firstPurchaseId,
      last_renewal: folded.lastRenewal,
      expiry: folded.expiry,
      latest_event: folded.latest,
      // #3695: the end date of the line's latest committed version (a line ended at its
      // paid-through day reads Cancels at End Date, #3358's `active_cancel_at_period_end`).
      ends_on: l.latest_ends_on ? String(l.latest_ends_on) : null,
    });
  }
}

/** Every included-Product line of the plan snapshots, one derived table. */
const PLAN_LINES_SQL = Object.values(PLAN_LINE_TABLE)
  .map((t) => `SELECT plan_snapshot_id, product_id, assigned_member_id FROM ${t}`).join(' UNION ALL ');

/**
 * Lines a Membership Plan includes, on each assignment's current snapshot, of an assignment that
 * was contracted (never one still in a cart, and one awaiting its first payment only while its
 * start date is ahead, #4875). Held by the line's own
 * member (#2657), else the plan's beneficiaries, else its owner — the Home card's rule. Current
 * while the assignment entitles (`entitledAssignmentSql()`) and has started; its events are those
 * of every Product Set linking a snapshot of the assignment, with a line for the Product. #4875: an
 * assignment that starts after today and was not cancelled is *upcoming*.
 */
async function loadPlanLineSources(
  gymId: string, productInfo: Map<number, RegisterProductInfo>, memberIds: number[] | null, today: string, add: Add,
) {
  const productIds = [...productInfo.keys()];
  const owner = memberIn('pa.member_id', memberIds);
  const assigned = memberIn('l.assigned_member_id', memberIds);
  const ben = memberIn('b.member_id', memberIds);
  const holders = memberIds == null ? 'TRUE' : `(${owner.sql} OR ${assigned.sql}
             OR EXISTS (SELECT 1 FROM plan_snapshot_beneficiaries b
                         WHERE b.plan_snapshot_id = pa.id AND ${ben.sql}))`;
  const { rows: lines } = await db.query<any>(
    `SELECT DISTINCT pa.id AS snapshot_id, pa.anchor_plan_snapshot_id AS anchor_id, pa.member_id AS owner_id,
            pa.starts_at, pa.ends_at, pa.status, pa.purchase_id, l.product_id, l.assigned_member_id,
            (${entitledAssignmentSql('pa')} AND pa.starts_at <= ?) AS current_flag,
            (pa.starts_at <= ?) AS started_flag,
            (pa.starts_at > ? AND pa.status NOT IN ('cancelled', 'expired', 'superseded')) AS upcoming_flag
       FROM plan_snapshots pa
       JOIN (${PLAN_LINES_SQL}) l ON l.plan_snapshot_id = pa.id
      WHERE pa.gym_id = ? AND pa.anchor_plan_snapshot_id IS NOT NULL
        AND pa.status <> 'in_cart' AND (pa.status <> 'pending_payment' OR pa.starts_at > ?)
        AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND l.product_id IN ${inList(productIds)}
        AND ${holders}`,
    [today, today, today, gymId, today, ...productIds, ...owner.params, ...assigned.params, ...ben.params],
  );
  if (lines.length === 0) return;
  const snapshotIds = [...new Set(lines.map((l) => Number(l.snapshot_id)))];
  const anchorIds = [...new Set(lines.map((l) => Number(l.anchor_id)))];
  const { rows: bens } = await db.query<any>(
    `SELECT plan_snapshot_id, member_id FROM plan_snapshot_beneficiaries
      WHERE gym_id = ? AND plan_snapshot_id IN ${inList(snapshotIds)} ORDER BY member_id`,
    [gymId, ...snapshotIds],
  );
  const bensBySnapshot = new Map<number, number[]>();
  for (const b of bens) {
    const list = bensBySnapshot.get(Number(b.plan_snapshot_id)) ?? [];
    list.push(Number(b.member_id));
    bensBySnapshot.set(Number(b.plan_snapshot_id), list);
  }
  const { rows: events } = await db.query<any>(
    `SELECT DISTINCT bs.anchor_plan_snapshot_id AS anchor_id, bel.product_id, ${EVENT_COLUMNS}
       FROM plan_snapshots bs
       JOIN product_set_plan_snapshots bj ON bj.plan_snapshot_id = bs.id
       JOIN billing_events be ON be.product_set_id = bj.product_set_id AND be.gym_id = bs.gym_id
       JOIN billing_event_lines bel ON bel.billing_event_id = be.id AND bel.product_id IN ${inList(productIds)}
      WHERE bs.gym_id = ? AND bs.anchor_plan_snapshot_id IN ${inList(anchorIds)}`,
    [...productIds, gymId, ...anchorIds],
  );
  const byAnchor = new Map<string, EventLineRow[]>();
  for (const e of events) {
    const k = `${e.anchor_id}:${e.product_id}`;
    const list = byAnchor.get(k) ?? [];
    list.push(e);
    byAnchor.set(k, list);
  }
  const seen = new Set<string>();
  for (const l of lines) {
    const holders = l.assigned_member_id != null ? [Number(l.assigned_member_id)]
      : (bensBySnapshot.get(Number(l.snapshot_id)) ?? [Number(l.owner_id)]);
    const folded = foldEvents(byAnchor.get(`${l.anchor_id}:${l.product_id}`) ?? [], today);
    const info = productInfo.get(Number(l.product_id));
    // #3695: a plan cancelling (or cancelled) at its End Date ends the plan's own entitlement
    // that day; a paid Product it includes follows its own term (`planLineCoverage()`).
    const coverage = planLineCoverage({
      plan_current: Number(l.current_flag) === 1,
      plan_started: Number(l.started_flag) === 1,
      plan_ends_on: isCancelledAssignmentStatus(l.status) || l.status === 'expired' ? dateOnly(l.ends_at) : null,
      billing_frequency: info?.billing_frequency ?? null,
      validity_days: info?.validity_days ?? null,
      last_renewal: folded.lastRenewal,
      paid_period_end: folded.expiry,
    }, today);
    for (const holder of holders) {
      const k = `${l.anchor_id}:${l.product_id}:${holder}`;
      if (seen.has(k)) continue;
      seen.add(k);
      add(Number(l.product_id), holder, {
        kind: 'plan_line',
        current: coverage.current,
        upcoming: Number(l.upcoming_flag) === 1,
        unpaid: folded.unpaid,
        started_on: dateOnly(l.starts_at),
        purchase_id: l.purchase_id != null ? Number(l.purchase_id) : folded.firstPurchaseId,
        last_renewal: folded.lastRenewal,
        expiry: coverage.expiry,
        latest_event: folded.latest,
        ends_on: coverage.ends_on,
      });
    }
  }
}
