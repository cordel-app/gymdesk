import { assignmentLineVersionId } from './assignment-config';
import { adjustmentInStoredBasis, directAdjustmentPercent, toDirectAdjustment } from '../domain/lineDirectAdjustment';
import { assignmentOfLegacyIdSql, isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { redirectEditToProductSet } from './assignment-edit-redirect';
import { addService as psAddService, removeService as psRemoveService } from './product-set-draft';
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { classifyProduct } from '../domain/productClassification';
import { SimulationService, ProductFrequency } from '../domain/billingSimulation';
import { productNameSql } from '../domain/productDisplayName';

/**
 * #631 — Additional Periodic Services on an Assigned Plan.
 *
 * Recurring Products attached directly to an assignment
 * (migration 164). They belong to the Assigned Plan, never to the Membership
 * Plan and never to a Promotion (#631 §4/§7): adding one changes nothing about
 * the Plan itself, and nothing here touches `promotion_*` or the Plan's
 * included benefits.
 *
 * The Product stays the source of truth for the price and the billing
 * frequency (#631 §2 — "use the existing Product definitions ... rather
 * than creating a new product/service model"), so those are read live from
 * `products` on every request instead of being copied onto the attachment.
 * Only the assignment-specific facts are stored: which item, how many, and the
 * effective window.
 *
 * Removal is future-only (#631 §3): it stamps `ends_at` rather than deleting
 * the row, so the Billing Simulation keeps the charges the service already
 * produced and only stops billing it afterwards. A service whose billing had
 * not started yet is deleted outright — it never produced a charge to preserve.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// A service can be attached while the plan still has billing ahead of it.
// 'cancelled'/'expired' assignments bill nothing further, so attaching a
// service to one would be a no-op the user could not see the effect of.
//
// #1108 §4: `draft` is in the list because Additional Products are part of what
// a Draft is for — they are added before the purchase is committed and they
// show up in its Billing Event Forecast. They bill nothing while the assignment
// is a Draft, because the nightly run reads `status = 'active'`.
const ATTACHABLE_STATUSES = ['in_cart', 'active', 'to_be_canceled', 'paused'];

const DUPLICATE_ERROR = 'This service is already attached to the Assigned Plan for that period';

// `products` is joined without a `deleted_at` filter on purpose: an item
// that is retired after being attached must keep billing and keep displaying
// (the FK has no ON DELETE CASCADE for the same reason). Its retired state is
// reported on the row instead, so the UI can flag it.
const LIVE_PRODUCT_COLUMNS = `
         ${productNameSql('gc')} AS product_name,
         gc.type AS product_type,
         gc.status AS product_status,
         gc.deleted_at AS product_deleted_at,
         gc.billing_frequency,
         gc.amount AS unit_price,
         gc.currency`;

// #2126 stage 3i: the two display reads (the Assigned Plan card's services and
// the Member card's ADDITIONAL SERVICES) read `product_periodical_snapshots`, kept
// equal to each version's lines by stage 2's dual-write (`syncProductSnapshotsOfVersion()`,
// run by every Draft writer's `touch()` and by `cloneConfiguration()`). The row keeps
// reporting the legacy line id (`source_id`), which is what the routes address a
// service by. Since stage 3k the Billing Simulation loader (`loadServicesForSimulation()`)
// reads it too: it runs outside any transaction, so it only ever sees committed rows,
// which the dual-write keeps equal to the legacy lines.
//
// #2125 M6b-19: the assignment is read from `plan_snapshots` (its current snapshot, named by the
// legacy id the routes still use), never from `user_memberships`.
const DISPLAY_SELECT = `
  SELECT ums.source_id AS id, ums.gym_id, pa.anchor_plan_snapshot_id AS user_membership_id, ums.product_id,
         ums.quantity, ums.starts_at, ums.ends_at, ums.created_at,
         ums.product_name AS snapshot_item_name,
         ums.product_type AS snapshot_product_type,
         ums.billing_frequency AS snapshot_billing_frequency,
         ums.unit_price AS snapshot_unit_price,
         ums.list_price AS snapshot_list_price,
         ums.direct_adjustment_action AS snapshot_direct_adjustment_action,
         ums.direct_adjustment_value AS snapshot_direct_adjustment_value,
         ums.tax_rate_percent AS snapshot_tax_rate_percent,
         gc.tax_behavior AS live_tax_behavior,
         ums.currency AS snapshot_currency,
         sch.anchor_date AS schedule_anchor,
         ${LIVE_PRODUCT_COLUMNS}
  FROM plan_snapshots pa
  JOIN product_set_periodical_snapshots lnk
    ON lnk.product_set_id = ${assignmentLineVersionId('pa.anchor_plan_snapshot_id')}
       AND ${isCurrentAssignmentSnapshotSql('pa')}
  JOIN product_periodical_snapshots ums
    ON ums.id = lnk.product_periodical_snapshot_id AND ums.gym_id = pa.gym_id
       AND ums.source_id IS NOT NULL
  JOIN products gc ON gc.id = ums.product_id
  LEFT JOIN product_set_schedules sch ON sch.id = ums.schedule_id
`;

// mysql2 may return DATE columns as Date objects rather than strings depending
// on the connection's timezone config (same note as user-memberships.ts) —
// every date leaves this module as a plain YYYY-MM-DD string.
function toDateOnly(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface AssignedPlanServiceRow {
  id: number;
  user_membership_id: number;
  product_id: number;
  quantity: number;
  starts_at: string;
  ends_at: string | null;
  product_name: string;
  /** #3634 — the line's frozen Product type (the live one only for a legacy line). */
  product_type: string | null;
  billing_frequency: ProductFrequency | null;
  unit_price: number;
  currency: string | null;
  /** False once the effective removal date has passed — kept for the billing history. */
  active: boolean;
  /**
   * The underlying Product has been retired (soft-deleted or made
   * inactive) since it was attached. It still bills — the attachment owns the
   * window, not the catalogue — but POST would no longer accept it, so the UI
   * flags it rather than presenting it as an ordinary item.
   */
  product_retired: boolean;
  /**
   * #635 — what the Product cost when the service was attached
   * (migration 174). `null` for an attachment made before that migration, which
   * is why the fields above then fall back to the live catalogue. Since stage 3
   * the Billing Simulation bills from this, and since #3634 the fields above
   * display it too, so an edited Product moves nothing on an existing line.
   */
  snapshot: {
    item_name: string;
    billing_frequency: ProductFrequency | null;
    unit_price: number;
    currency: string | null;
  } | null;
}

/**
 * #3634 — what a service line displays: its name, type, billing frequency, unit price and
 * currency come from the line's snapshot (frozen when it was attached, #635 §17), so editing
 * the Product afterwards moves nothing about an existing line. A legacy line whose snapshot
 * captured no price keeps the pre-snapshot behaviour and reads the live catalogue, and a
 * snapshot column left empty falls back to the live value for that column alone.
 */
function displayedFigures(row: any): Pick<AssignedPlanServiceRow,
  'product_name' | 'product_type' | 'billing_frequency' | 'unit_price' | 'currency'> {
  const frozen = row.snapshot_unit_price != null;
  const pick = (snap: unknown, live: unknown) => (frozen && snap != null ? snap : live);
  const unit = frozen ? row.snapshot_unit_price : row.unit_price;
  return {
    product_name: pick(row.snapshot_item_name, row.product_name) as string,
    product_type: (pick(row.snapshot_product_type, row.product_type) ?? null) as string | null,
    billing_frequency: (pick(row.snapshot_billing_frequency, row.billing_frequency) ?? null) as ProductFrequency | null,
    unit_price: unit != null ? Number(unit) : 0,
    currency: (pick(row.snapshot_currency, row.currency) ?? null) as string | null,
  };
}

function shape(row: any): AssignedPlanServiceRow {
  const endsAt = row.ends_at != null ? toDateOnly(row.ends_at) : null;
  return {
    id: row.id,
    user_membership_id: row.user_membership_id,
    product_id: row.product_id,
    quantity: Number(row.quantity),
    starts_at: toDateOnly(row.starts_at),
    ends_at: endsAt,
    // #3634 — the line's own frozen copy decides what it displays; the live catalogue is read
    // only for a legacy line with no snapshot (no frozen price), which has nothing else to show.
    ...displayedFigures(row),
    active: endsAt == null || endsAt >= todayISO(),
    product_retired: row.product_deleted_at != null || row.product_status !== 'active',
    snapshot: row.snapshot_unit_price != null ? {
      item_name: row.snapshot_item_name,
      billing_frequency: (row.snapshot_billing_frequency ?? null) as ProductFrequency | null,
      unit_price: Number(row.snapshot_unit_price),
      currency: row.snapshot_currency ?? null,
    } : null,
  };
}

/** Every service attached to one Assigned Plan, oldest window first. */
export async function loadAssignedPlanServices(gymId: string, umId: number): Promise<AssignedPlanServiceRow[]> {
  const { rows } = await db.query(
    `${DISPLAY_SELECT} WHERE ums.gym_id = ? AND pa.anchor_plan_snapshot_id = ? ORDER BY ums.starts_at ASC, ums.source_id ASC`,
    [gymId, umId],
  );
  return rows.map(shape);
}

/**
 * The same rows for several Assigned Plans in one query, flat and oldest
 * window first. Used by the Member-level ADDITIONAL SERVICES section (#634
 * §4), which lists every service the Member pays for across all of their
 * Membership Plans rather than one plan at a time.
 */
export async function loadServicesForAssignments(
  gymId: string, umIds: number[],
): Promise<AssignedPlanServiceRow[]> {
  if (umIds.length === 0) return [];
  const { rows } = await db.query(
    `${DISPLAY_SELECT} WHERE ums.gym_id = ? AND pa.anchor_plan_snapshot_id IN (${umIds.map(() => '?').join(',')})
     ORDER BY ums.starts_at ASC, ums.source_id ASC`,
    [gymId, ...umIds],
  );
  return rows.map(shape);
}

/**
 * The same rows, grouped per Assigned Plan and mapped onto the Billing
 * Simulation engine's input — one query for every assignment the simulation
 * covers, rather than one per assignment.
 *
 * #635 stage 3: the name, price and billing frequency come from the snapshot
 * taken when the service was attached (§11, §17), so repricing the Product
 * Item leaves every assignment already paying for it alone. A row attached
 * before migration 174 has no snapshot and keeps resolving live — which is
 * what it has always done. The rows the *UI* renders still show both (`snapshot`
 * alongside the live values), so a repriced item is still visible as such.
 */
export async function loadServicesForSimulation(
  gymId: string, umIds: number[],
): Promise<Map<number, SimulationService[]>> {
  const byAssignment = new Map<number, SimulationService[]>();
  if (umIds.length === 0) return byAssignment;

  const { rows } = await db.query(
    `${DISPLAY_SELECT} WHERE ums.gym_id = ? AND pa.anchor_plan_snapshot_id IN (${umIds.map(() => '?').join(',')})
     ORDER BY ums.starts_at ASC, ums.source_id ASC`,
    [gymId, ...umIds],
  );
  for (const row of rows) {
    const shaped = shape(row);
    const list = byAssignment.get(shaped.user_membership_id) ?? [];
    // Either the whole snapshot or none of it: a snapshot that recorded "no
    // billing frequency" must not silently pick the item's current one up.
    const priced = shaped.snapshot ?? {
      item_name: shaped.product_name,
      billing_frequency: shaped.billing_frequency,
      unit_price: shaped.unit_price,
    };
    list.push({
      id: shaped.id,
      productId: shaped.product_id,
      name: priced.item_name,
      billingFrequency: priced.billing_frequency,
      unitPrice: priced.unit_price,
      // #3360 — the direct discount frozen on a snapshot's unit price, stated beside it.
      listUnitPrice: shaped.snapshot && row.snapshot_list_price != null ? Number(row.snapshot_list_price) : null,
      directDiscountPercent: shaped.snapshot ? directAdjustmentPercent(
        toDirectAdjustment(row.snapshot_direct_adjustment_action, row.snapshot_direct_adjustment_value)) : null,
      // #4339 — a Waive / Fixed Discount / Fixed Price, its amount in the line's stored basis.
      directAdjustment: shaped.snapshot ? adjustmentInStoredBasis(
        toDirectAdjustment(row.snapshot_direct_adjustment_action, row.snapshot_direct_adjustment_value),
        row.live_tax_behavior, row.snapshot_tax_rate_percent) : null,
      quantity: shaped.quantity,
      startsOn: shaped.starts_at,
      endsOn: shaped.ends_at,
      // #2964 — the line's schedule, as `loadProductSetSimulationAssignment()` reads it, so a line
      // joining mid-cycle is prorated up to the billing calendar in this forecast too.
      alignTo: row.schedule_anchor != null ? toDateOnly(row.schedule_anchor) : null,
    });
    byAssignment.set(shaped.user_membership_id, list);
  }
  return byAssignment;
}

export const userMembershipServicesRouter = Router({ mergeParams: true });

interface AssignedPlan {
  id: number;
  status: string;
  starts_at: string;
  ends_at: string | null;
}

async function loadAssignedPlan(gymId: string, id: unknown): Promise<AssignedPlan | null> {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  const { rows } = await db.query(
    `SELECT pa.anchor_plan_snapshot_id AS id, pa.status, pa.starts_at, pa.ends_at
       FROM plan_snapshots pa WHERE ${assignmentOfLegacyIdSql('?', 'pa')} AND pa.gym_id = ?`,
    [numeric, gymId],
  );
  if (rows.length === 0) return null;
  return {
    id: rows[0].id,
    status: rows[0].status,
    starts_at: toDateOnly(rows[0].starts_at),
    ends_at: rows[0].ends_at != null ? toDateOnly(rows[0].ends_at) : null,
  };
}

userMembershipServicesRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const plan = await loadAssignedPlan(gymId, (req.params as any).id);
  if (!plan) return res.status(404).json({ error: 'Membership not found' });
  res.json(await loadAssignedPlanServices(gymId, plan.id));
});

userMembershipServicesRouter.post('/', requireModuleWrite('PAYMENTS'), async (req, res) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number((req.params as any).id), action: 'update', detail: { add_service: req.body },
    mutate: async (tx, d) => { const r = await psAddService(tx, d, req.body, { legacy: true }); return 'kind' in r ? r : { ok: true as const }; },
    // The route's own contract is the attachment it created, not the list.
    respond: async () => {
      const list = await loadAssignedPlanServices(gymId, Number((req.params as any).id));
      const mine = list.filter((r: any) => Number(r.product_id) === Number(req.body?.product_id));
      return mine[mine.length - 1] ?? list[list.length - 1];
    },
    status: 201,
  })) return;
  const plan = await loadAssignedPlan(gymId, (req.params as any).id);
  if (!plan) return res.status(404).json({ error: 'Membership not found' });
  if (!ATTACHABLE_STATUSES.includes(plan.status)) {
    return res.status(409).json({ error: 'Services cannot be added to a cancelled or expired Assigned Plan' });
  }

  // #1325 PR 3e-4a: the attachment is the version's (above); a plan whose
  // version takes no edit (awaiting payment) answers here.
  return res.status(409).json({ error: 'Services cannot be added to a membership awaiting payment' });
});

/**
 * #631 §3 — future-only removal. A service that is already being billed keeps
 * every charge up to today and stops afterwards (`ends_at = today`); one whose
 * billing has not started yet is deleted, since an `ends_at` before `starts_at`
 * would be meaningless (and violates chk_ums_ends_at).
 */
userMembershipServicesRouter.delete('/:serviceId', requireModuleWrite('PAYMENTS'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const serviceId = Number(req.params.serviceId);
  if (!Number.isInteger(serviceId) || serviceId <= 0) {
    return res.status(400).json({ error: 'serviceId must be a positive integer' });
  }
  let removed: { deleted: boolean; ends_at: string | null } = { deleted: false, ends_at: null };
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number((req.params as any).id), action: 'update', detail: { remove_service: req.params.serviceId },
    // The service id on the screen is the current version's row; the version
    // being edited carries its own copy of it (cloned with the configuration),
    // found by Product and start date, so the removal is addressed by that.
    mutate: async (tx, d) => {
      // #2126 stage 3n — the id on the screen is the line `loadAssignedPlanServices()`
      // reported, i.e. `product_periodical_snapshots.source_id` (the legacy line id).
      // That line is a committed one, so its snapshot is already synced.
      const { rows } = await tx.query<{ product_id: number; starts_at: string; line_ref: number | null }>(
        'SELECT product_id, starts_at, line_ref FROM product_periodical_snapshots WHERE source_id = ? AND gym_id = ?', [serviceId, d.gym_id]);
      if (!rows[0]) return { kind: 'not_found' as const };
      // #1865: a purchase is recognised across versions by its line_ref, so two
      // lines of one Product are never confused; a line that predates it is the
      // Product's one line, found by Product and start date as before.
      // #2126 stage 3s — the edited version's own copy is found in its synced
      // snapshots too (`cloneConfiguration()` syncs the clone it makes, and every
      // Draft writer syncs in `touch()`); its `source_id` is the legacy line id.
      const { rows: own } = rows[0].line_ref != null
        ? await tx.query<{ id: number }>(
          `SELECT s.source_id AS id FROM product_set_periodical_snapshots lnk
             JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
            WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.line_ref = ? AND s.source_id IS NOT NULL
            ORDER BY s.source_id DESC LIMIT 1`,
          [d.gym_id, d.id, rows[0].line_ref])
        : await tx.query<{ id: number }>(
          `SELECT s.source_id AS id FROM product_set_periodical_snapshots lnk
             JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
            WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.product_id = ? AND s.starts_at <=> ? AND s.source_id IS NOT NULL
            ORDER BY s.source_id DESC LIMIT 1`,
          [d.gym_id, d.id, rows[0].product_id, rows[0].starts_at]);
      if (!own[0]) return { kind: 'not_found' as const };
      const out = await psRemoveService(tx, d, Number(own[0].id), { legacy: true });
      if ('kind' in out) return out;
      removed = { deleted: out.deleted, ends_at: out.ends_at };
      return { ok: true as const };
    },
    respond: async () => ({ id: serviceId, deleted: removed.deleted, ends_at: removed.ends_at }),
  })) return;
  const plan = await loadAssignedPlan(gymId, (req.params as any).id);
  if (!plan) return res.status(404).json({ error: 'Membership not found' });
  return res.status(409).json({ error: 'Services cannot be removed from a membership that is closed or awaiting payment' });
});
