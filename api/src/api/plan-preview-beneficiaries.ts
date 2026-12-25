// #4329 — the beneficiaries an Add Plan preview is quoted for, with the One per Member Products
// each already holds, so the overview can show such a Product once per member and "Already owned"
// only for the member who holds it. Ownership is `memberHoldsProduct()`, the very rule that marks a
// Draft's line `already_owned` at commit (#3629 stage 3), asked per member and never for the family.

import { db } from '../infra/db';
import type { MemberPlanOverview, PreviewBeneficiary } from '../domain/memberPlanOverview';
import { memberHoldsProduct } from './one-per-member';

export async function loadPreviewBeneficiaries(
  gymId: string, memberIds: readonly number[], overview: MemberPlanOverview | null,
): Promise<PreviewBeneficiary[]> {
  if (memberIds.length === 0) return [];
  const marks = memberIds.map(() => '?').join(',');
  const { rows } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${marks})`,
    [gymId, ...memberIds],
  );
  const names = new Map(rows.map((r) => [Number(r.id), String(r.name ?? '')]));
  const productIds = [...new Set((overview?.products ?? []).filter((p) => p.one_per_member).map((p) => p.product_id))];
  const out: PreviewBeneficiary[] = [];
  for (const memberId of memberIds) {
    if (!names.has(memberId)) continue;
    const owned = new Set<number>();
    for (const productId of productIds) {
      if (await memberHoldsProduct(db, gymId, memberId, productId)) owned.add(productId);
    }
    out.push({ member_id: memberId, name: names.get(memberId) as string, owned_product_ids: owned });
  }
  return out;
}

/**
 * The `beneficiary_member_ids` value (`1,2`) of a query: `undefined` when absent, `null` when malformed.
 * Order is kept (it is the card's), duplicates dropped.
 */
export function parsePreviewBeneficiaryIds(query: Record<string, unknown>): number[] | null | undefined {
  const raw = query.beneficiary_member_ids;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return null;
  const ids: number[] = [];
  for (const part of raw.split(',').filter(Boolean)) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n <= 0) return null;
    if (!ids.includes(n)) ids.push(n);
  }
  return ids.length > 0 ? ids : null;
}
