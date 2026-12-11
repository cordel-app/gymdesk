import { NextFunction, Request, Response, Router } from 'express';
import { getTenantContext } from '../infra/tenantContext';
import { findMemberModeLink } from '../infra/member-mode-link';

/**
 * #4328: whether the Support bar may offer Member mode. Answers only a
 * superadmin acting as themselves (Support Mode: no impersonation, no Member
 * mode header), from the authenticated Clerk user and the gym of this request
 * through the same lookup `tenantContext` applies to every Member mode request.
 * The answer is a UX hint: nothing is authorized by it, and every Member mode
 * request is still checked on its own.
 */
export const meMemberModeRouter = Router();

meMemberModeRouter.get('/eligibility', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ctx = getTenantContext(req);
    if (!ctx.isSuperadmin || ctx.impersonatedUserId) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const link = await findMemberModeLink(ctx.gymId, ctx.userId);
    return res.json({ eligible: !!link });
  } catch (err) {
    return next(err);
  }
});
