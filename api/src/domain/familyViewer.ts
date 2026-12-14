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
