/**
 * #4456 — the Membership Plan image a Member's Assigned Plan row shows: the
 * circular thumbnail left of the Plan name (the stored thumbnail, the original
 * image when there is none) and the original image the standard Plan image
 * modal opens (the thumbnail when there is no original). `null` when the Plan
 * has no image at all, so the row keeps its name-only presentation and never
 * draws an empty placeholder or a button that opens an empty viewer.
 */
export interface AssignedPlanImage {
  /** The catalogue Plan, whose details the modal reads (null for a row with none). */
  membershipPlanId: number | null;
  name: string;
  thumbnailUrl: string;
  imageUrl: string;
}

export function assignedPlanImage(row: {
  membership_plan_id?: number | null;
  plan_name: string | null;
  plan_image_url?: string | null;
  plan_image_thumbnail_url?: string | null;
}): AssignedPlanImage | null {
  const original = row.plan_image_url?.trim() || null;
  const thumbnail = row.plan_image_thumbnail_url?.trim() || null;
  const thumbnailUrl = thumbnail ?? original;
  if (!thumbnailUrl) return null;
  return {
    membershipPlanId: row.membership_plan_id ?? null,
    name: row.plan_name ?? '',
    thumbnailUrl,
    imageUrl: original ?? thumbnailUrl,
  };
}
