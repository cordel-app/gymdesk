/**
 * #4483 stage 3 — the Admin's Remove member flow on the Family tab. The rule (what blocks a
 * removal, what moves with the member) is the API's: `GET /members/:id/family/members/:otherId/removal`
 * previews it and `DELETE` enforces it (409 `removal_blocked`). This module only decides which
 * dialog draws that answer and where each item links to.
 */

export interface RemovalPlanItem {
  anchor_plan_snapshot_id: number;
  product_set_owner_member_id: number;
  name: string;
  image_thumbnail_url: string | null;
}

export interface RemovalProductItem {
  line_id: number;
  /** The catalogue Product the line was sold from (#4559: its detail modal reads it); null if gone. */
  product_id?: number | null;
  product_set_owner_member_id: number;
  name: string;
  image_thumbnail_url: string | null;
}

export interface RemovalItems { plans: RemovalPlanItem[]; products: RemovalProductItem[] }

/**
 * #4645 stage 4 — the payments a member keeps owing through a family change, as the API lists them
 * (`pending_payments` on both previews): name, amount (euros, two-decimal string) and the total.
 * The API decides what is owed; the dialogs only draw it.
 */
export interface PendingPayment {
  billing_event_id: number;
  name: string | null;
  amount: string;
  billing_date: string | null;
  status: string | null;
}
export interface PendingPayments {
  payer_member_id: number;
  payer_name: string;
  items: PendingPayment[];
  total: string;
}

export interface RemovalPreview {
  member_id: number;
  can_remove: boolean;
  blocking: RemovalItems;
  moving: RemovalItems;
  /** The family owner's pending payments, which stay theirs (#4645 stage 4). */
  pending_payments?: PendingPayments | null;
}

/**
 * Which dialog a Remove opens: `blocked` explains a refusal and offers no confirm, `move`
 * confirms the removal and lists what leaves with the member, `confirm` is the plain question.
 * A refusal with nothing to list (the owner) is left to the server's own error.
 */
export type RemovalStep =
  | { kind: 'blocked'; items: RemovalItems }
  | { kind: 'move'; items: RemovalItems }
  | { kind: 'confirm' };

const hasItems = (i: RemovalItems | null | undefined): i is RemovalItems =>
  !!i && ((i.plans?.length ?? 0) > 0 || (i.products?.length ?? 0) > 0);

export function removalStep(preview: RemovalPreview | null): RemovalStep {
  if (!preview) return { kind: 'confirm' };
  if (hasItems(preview.blocking)) return { kind: 'blocked', items: preview.blocking };
  if (hasItems(preview.moving)) return { kind: 'move', items: preview.moving };
  return { kind: 'confirm' };
}

/**
 * The blocking items of a `DELETE` refused with 409 `removal_blocked` (the family changed between
 * the preview and the confirm), or `null` for any other failure.
 */
export function blockingFromRefusal(err: unknown, code: 'removal_blocked' | 'join_blocked' = 'removal_blocked'): RemovalItems | null {
  const e = err as { status?: number; body?: { code?: string; blocking?: RemovalItems } } | null;
  if (e?.body?.code !== code) return null;
  const b = e.body.blocking;
  const items = { plans: b?.plans ?? [], products: b?.products ?? [] };
  return hasItems(items) ? items : null;
}

/** A plan's details: its owner's Products tab with the plan expanded (`?plan=` is its anchor). */
export function removalPlanHref(item: RemovalPlanItem, locale: string): string {
  return `/${locale}/members?member=${item.product_set_owner_member_id}&tab=products_services&plan=${item.anchor_plan_snapshot_id}`;
}

/** A recurring Product's place: its owner's Products tab. */
export function removalProductHref(item: RemovalProductItem, locale: string): string {
  return `/${locale}/members?member=${item.product_set_owner_member_id}&tab=products_services`;
}

/**
 * #4485 — the Admin's Add member flow on the Family tab, the inverse of a removal. The API decides
 * (`GET /members/:id/family/members/joining/:otherId` previews, `POST /members/:id/family/members`
 * enforces with 409 `join_blocked` and, until `confirm_transfer: true` is sent, 409
 * `join_confirmation_required`); this only picks the dialog. `confirm` here means no dialog at
 * all: a member with nothing to hand over joins as before.
 */
export interface JoinPreview {
  member_id: number;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
  modified_at: string | null;
  can_join: boolean;
  requires_confirmation: boolean;
  blocking: RemovalItems;
  moving: RemovalItems;
  /** The joining member's pending payments, which stay theirs (#4645 stage 4). */
  pending_payments?: PendingPayments | null;
}

export function joinStep(preview: JoinPreview | null): RemovalStep {
  if (!preview) return { kind: 'confirm' };
  if (hasItems(preview.blocking)) return { kind: 'blocked', items: preview.blocking };
  if (hasItems(preview.moving)) return { kind: 'move', items: preview.moving };
  return { kind: 'confirm' };
}

/** The moving items of a `POST` refused with 409 `join_confirmation_required`, or `null`. */
export function movingFromJoinRefusal(err: unknown): RemovalItems | null {
  const e = err as { body?: { code?: string; moving?: RemovalItems } } | null;
  if (e?.body?.code !== 'join_confirmation_required') return null;
  const m = e.body.moving;
  const items = { plans: m?.plans ?? [], products: m?.products ?? [] };
  return hasItems(items) ? items : null;
}
