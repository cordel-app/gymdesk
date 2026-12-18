import { mayViewPayments } from './familyAddRights';

/**
 * #4309 — the Viewer role of a Family member. Pure; the SQL half is `api/family-viewer.ts`.
 *
 * The Family Owner may give any other member of their Family the Viewer role. A Viewer
 * reads what the owner reads in the Members App's Payments and Purchases tabs — the
 * owner's own ledger and purchases, since the owner is the family's payer — and gains
 * no right to buy, add or pay: every write route keeps scoping to the caller.
 */

/** A row reads as a Viewer only when it is flagged and is not the owner's. */
export function isFamilyViewer(row: { is_owner: unknown; is_viewer: unknown }): boolean {
  return Number(row.is_viewer) === 1 && Number(row.is_owner) !== 1;
}

/**
 * Whose Payments and Purchases the caller reads: their own when they may view
 * Payments themselves (#2776: the owner, or a member with no family), the Family
 * Owner's when they are a Viewer, else nobody (`null` = refuse).
 */
export function paymentsReadSubject(memberId: number, familyOwnerMemberId: number | null, viewer: boolean): number | null {
  if (mayViewPayments(memberId, familyOwnerMemberId)) return memberId;
  if (viewer && familyOwnerMemberId != null) return familyOwnerMemberId;
  return null;
}

/** `PUT /me/family/members/:memberId/viewer`'s body: `{ is_viewer: boolean }`, nothing coerced. */
export function parseViewerInput(body: unknown): { ok: true; isViewer: boolean } | { ok: false; error: string } {
  const value = (body as { is_viewer?: unknown } | null)?.is_viewer;
  if (typeof value !== 'boolean') return { ok: false, error: 'is_viewer must be a boolean' };
  return { ok: true, isViewer: value };
}

export type ViewerChangeRefusal =
  | { status: 403; code: 'family_owner_only'; message: string }
  | { status: 404; code: 'family_member_not_found'; message: string }
  | { status: 400; code: 'owner_cannot_be_viewer'; message: string };

/**
 * Whether the caller may set `targetMemberId`'s Viewer role: the Family Owner (from the
 * Members App), or staff (#4405, `staff: true`, the Admin's Family tab, already gated by
 * MEMBERS write), only for a non-owner member of that Family. `familyMemberIds` are the
 * Family's members (the caller included, for the owner).
 */
export function viewerChangeRefusal(
  callerMemberId: number | null, familyOwnerMemberId: number | null, familyMemberIds: number[], targetMemberId: number,
  opts: { staff?: boolean } = {},
): ViewerChangeRefusal | null {
  if (!opts.staff && (familyOwnerMemberId == null || familyOwnerMemberId !== callerMemberId)) {
    return { status: 403, code: 'family_owner_only', message: 'Only the Family Owner can manage Viewers' };
  }
  if (!familyMemberIds.includes(targetMemberId)) {
    return { status: 404, code: 'family_member_not_found', message: 'Family member not found' };
  }
  if (targetMemberId === familyOwnerMemberId) {
    return { status: 400, code: 'owner_cannot_be_viewer', message: 'The Family Owner already sees everything a Viewer sees' };
  }
  return null;
}

/**
 * #4645 stage 3 — what a Member may read of the money records in the Members App.
 *
 * `memberId` is the caller: their own records are always theirs to read (§3), whatever
 * their family or role, and stay theirs after they leave a family or stop being owner.
 * `viewerOf` is the extra, time-bounded access of a Viewer (§4–5): the current Family
 * Owner's records from the start of the Viewer's open grant. Null when the caller is no
 * Viewer, has no open grant, or is the owner. The SQL half is `api/family-add-rights.ts`.
 */
export interface FinancialReadScope {
  memberId: number;
  viewerOf: { ownerMemberId: number; since: Date } | null;
}

/** The scope of `memberId` from their family row (null = no family) and the start of their open grant. */
export function financialReadScope(
  memberId: number,
  family: { owner_id: number | null; is_owner: unknown; is_viewer: unknown; viewer_since: Date | null } | null,
): FinancialReadScope {
  if (!family || family.owner_id == null || family.viewer_since == null) return { memberId, viewerOf: null };
  const ownerMemberId = Number(family.owner_id);
  if (!isFamilyViewer(family) || ownerMemberId === memberId) return { memberId, viewerOf: null };
  return { memberId, viewerOf: { ownerMemberId, since: family.viewer_since } };
}

/**
 * Whether the scope reads a Billing Event: the caller is its recorded payer (`recordedPayer()`:
 * `payer_member_id`, else the beneficiary), or the caller is a Viewer, the owner is its recorded
 * payer and it was paid (`paidAt`, the completion of its payment) strictly after the grant
 * started. An unpaid event of the owner has no payment date, so a Viewer does not read it.
 */
export function mayReadBillingEvent(scope: FinancialReadScope, event: { payerMemberId: number; paidAt: Date | null }): boolean {
  if (event.payerMemberId === scope.memberId) return true;
  const v = scope.viewerOf;
  return v != null && event.payerMemberId === v.ownerMemberId && event.paidAt != null && event.paidAt.getTime() > v.since.getTime();
}

/** Whether the scope reads a Purchase: its own, or the owner's created on or after the grant started. */
export function mayReadPurchase(scope: FinancialReadScope, purchase: { ownerMemberId: number; createdAt: Date }): boolean {
  if (purchase.ownerMemberId === scope.memberId) return true;
  const v = scope.viewerOf;
  return v != null && purchase.ownerMemberId === v.ownerMemberId && purchase.createdAt.getTime() >= v.since.getTime();
}
