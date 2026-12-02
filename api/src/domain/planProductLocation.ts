/**
 * #3744 stage 2: which Products a Membership Plan may carry and which it must
 * carry, decided by the plan's location (stage 1: a physical Center or Online).
 *
 * - An **Online** plan (`center_access_mode = 'online'`) may select only Products
 *   marked `online_product`, and every `mandatory_online` Product is part of it
 *   instead of the `mandatory` ones (#3743's flags).
 * - A **physical** plan (every other mode, a legacy plan that combined On-line
 *   with Centers included) may select only non-online Products, and keeps #893:
 *   every `mandatory` Product is part of it.
 *
 * Pure; the one place this is decided. `mandatoryPlanBenefits.ts` asks it which
 * flag makes a Product mandatory, the section `PUT` asks it which Products are
 * selectable, and the plan read reports the answer to the Admin
 * (`selectable_product_ids`), which decides nothing itself.
 */
import { isOnlineLocationMode } from './planLocation';

export interface LocatedProduct {
  online_product?: boolean | number | null;
  mandatory?: boolean | number | null;
  mandatory_online?: boolean | number | null;
}

function flag(v: boolean | number | null | undefined): boolean {
  return v === true || Number(v) === 1;
}

/** Whether a plan whose center access mode is `mode` is an Online plan. */
export function isOnlinePlan(mode: string | null | undefined): boolean {
  return isOnlineLocationMode(mode);
}

/** Whether `product` may be selected in a section of a plan at this location. */
export function productFitsPlanLocation(product: LocatedProduct, online: boolean): boolean {
  return online ? flag(product.online_product) : !flag(product.online_product);
}

/** Whether `product` is part of every plan at this location (and cannot be removed). */
export function isMandatoryForPlanLocation(product: LocatedProduct, online: boolean): boolean {
  return online ? flag(product.mandatory_online) : flag(product.mandatory);
}

/** The SQL condition, over a `products` alias, that selects the mandatory candidates at this location. */
export function mandatoryForPlanLocationSql(alias: string, online: boolean): string {
  return online ? `${alias}.mandatory_online = 1` : `${alias}.mandatory = 1`;
}
