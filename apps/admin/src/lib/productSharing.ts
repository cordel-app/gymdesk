/** #4493 stage 3: how a Product's sharing reads on a read-only surface (gym and Base lists, expanded row). */

type SharingLabelKey = 'sharing_individual' | 'sharing_shared' | 'sharing_by_service';

/**
 * #4557: the label a Professional Service Sharing Type reads under on a
 * Product: `individual` is Individual, `family` is Family (the Product's
 * `sharing_shared` label), `mixed` — a legacy Product linked to several
 * services that disagree — is "Set by each Professional Service".
 */
function serviceSharingLabelKey(value: string | null | undefined): SharingLabelKey | null {
  if (value === 'individual') return 'sharing_individual';
  if (value === 'family') return 'sharing_shared';
  if (value === 'mixed') return 'sharing_by_service';
  return null;
}

/**
 * The label key a read-only surface (expanded row, list column) shows for a
 * Product's sharing. A sessions Product that is not One per Member reads the
 * Sharing Type of its linked Professional Service, which the API derives as
 * `service_sharing_type` (#4557); with none linked (a System Product, a legacy
 * gym Product) it reads "Set by each Professional Service" (#4493 stage 3).
 * Individual (One per Member) and any other type read their stored value.
 */
export function productSharingLabelKey(item: {
  type?: string | null;
  sharing_type?: string | null;
  service_sharing_type?: string | null;
}): string | null {
  if (!item.sharing_type) return null;
  if (item.sharing_type === 'individual') return 'sharing_individual';
  if (item.type !== 'sessions') return 'sharing_shared';
  return serviceSharingLabelKey(item.service_sharing_type) ?? 'sharing_by_service';
}

/**
 * #4557: what the Product form's read-only Sharing type shows for the
 * Professional Services currently selected, before the save — the same
 * derivation as the API's `sessionsProductSharingType()`: the services' one
 * Sharing Type, "Set by each Professional Service" when several disagree, and
 * `sharing_select_service` while none is selected. A service read without a
 * Sharing Type is the API's default, Family.
 */
export function selectedServicesSharingLabelKey(
  services: readonly { sharing_type?: string | null }[],
): SharingLabelKey | 'sharing_select_service' {
  if (services.length === 0) return 'sharing_select_service';
  const values = new Set(services.map((s) => (s.sharing_type === 'individual' ? 'individual' : 'family')));
  return values.size === 1 ? serviceSharingLabelKey([...values][0])! : 'sharing_by_service';
}
