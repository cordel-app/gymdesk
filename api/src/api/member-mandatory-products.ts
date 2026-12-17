import { Router, type Request, type Response, type NextFunction } from 'express';
import { getTenantContext } from '../infra/tenantContext';
import { loadMandatoryProductRegister } from './mandatory-product-register';
import { getRequestLocale } from '../infra/locale';

/**
 * #3681 — `GET /members/:memberId/mandatory-products`: the family-wide Mandatory Products
 * register shown at the foot of the Member card's Products tab. The same rows whichever
 * member of the family the URL names; read-only, behind MEMBERS read access. Each row names its
 * Product in that row's Member's language (#4578, `loadRegisterFor()`).
 */
export const memberMandatoryProductsRouter = Router({ mergeParams: true });

memberMandatoryProductsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number((req.params as any).memberId);
  if (!Number.isInteger(memberId) || memberId < 1) return res.status(404).json({ error: 'Member not found' });
  try {
    const items = await loadMandatoryProductRegister(gymId, memberId, getRequestLocale(req));
    if (items == null) return res.status(404).json({ error: 'Member not found' });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});
