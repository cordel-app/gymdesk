/**
 * #3743 — the one place that decides a Product's three "mandatory / online"
 * flags after a write.
 *
 * * **Online product** (`online_product`) marks a Product that applies only to
 *   contracted online services.
 * * **Mandatory online** (`mandatory_online`) is the online counterpart of
 *   **Mandatory** (`mandatory`, #832) and exists only on an Online product.
 * * **Mandatory** and **Mandatory online** are mutually exclusive, and an
 *   Online product is never **Mandatory**.
 *
 * The request's values win over the stored ones: a flag the request turns on
 * clears a stored flag it excludes (enabling Online product clears a stored
 * Mandatory; turning Online product off clears a stored Mandatory online),
 * while a request that itself names two excluded flags as `true` is refused —
 * the server never picks for it. Absent (`undefined` / `null`) keeps the
 * stored value, the shape every flag of `PUT /products/:id` has.
 *
 * Pure: no I/O, no locale key.
 */
export interface ProductOnlineFlags {
  mandatory: boolean;
  online_product: boolean;
  mandatory_online: boolean;
}

export type ProductOnlineFlagsRequest = {
  [K in keyof ProductOnlineFlags]?: boolean | null;
};

export type ProductOnlineFlagsDecision =
  | { ok: true; value: ProductOnlineFlags }
  | {
    ok: false;
    error: string;
    code: 'mandatory_online_excludes_mandatory' | 'online_product_not_mandatory' | 'mandatory_online_requires_online_product';
  };

export const NO_ONLINE_FLAGS: ProductOnlineFlags = { mandatory: false, online_product: false, mandatory_online: false };

export function decideProductOnlineFlags(
  requested: ProductOnlineFlagsRequest,
  stored: ProductOnlineFlags = NO_ONLINE_FLAGS,
): ProductOnlineFlagsDecision {
  const asked = (k: keyof ProductOnlineFlags) => requested[k] !== undefined && requested[k] !== null;
  const value = (k: keyof ProductOnlineFlags) => (asked(k) ? Boolean(requested[k]) : stored[k]);

  const online = value('online_product');
  let mandatory = value('mandatory');
  let mandatoryOnline = value('mandatory_online');

  if (asked('mandatory') && requested.mandatory && asked('mandatory_online') && requested.mandatory_online) {
    return {
      ok: false,
      code: 'mandatory_online_excludes_mandatory',
      error: 'mandatory and mandatory_online cannot both be enabled',
    };
  }
  if (online && mandatory) {
    if (asked('mandatory') && requested.mandatory) {
      return {
        ok: false,
        code: 'online_product_not_mandatory',
        error: 'an online product cannot be mandatory; use mandatory_online',
      };
    }
    mandatory = false;
  }
  if (mandatoryOnline && !online) {
    if (asked('mandatory_online') && requested.mandatory_online) {
      return {
        ok: false,
        code: 'mandatory_online_requires_online_product',
        error: 'mandatory_online requires online_product',
      };
    }
    mandatoryOnline = false;
  }
  if (mandatory && mandatoryOnline) {
    // Only reachable when one of the two was stored and the other requested:
    // enabling one clears the other.
    if (asked('mandatory_online') && requested.mandatory_online) mandatory = false;
    else mandatoryOnline = false;
  }
  return { ok: true, value: { mandatory, online_product: online, mandatory_online: mandatoryOnline } };
}
