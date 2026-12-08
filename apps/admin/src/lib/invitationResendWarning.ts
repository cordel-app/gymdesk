/**
 * #3964 follow-up: a resend (`POST /members/:id/reinvite`, `POST /staff/:id/access`)
 * that sent the replacement invitation but could not revoke a previous one answers
 * `warning: 'previous_invitation_not_revoked'`. The Admin shows it as an orange
 * warning toast instead of the success one; the resend itself succeeded.
 *
 * Mirrors `PREVIOUS_INVITATION_NOT_REVOKED` in `api/src/infra/clerk-invitation-resend.ts`.
 */
export const PREVIOUS_INVITATION_NOT_REVOKED = 'previous_invitation_not_revoked';

/** Whether a resend's response carries the "previous invitation not revoked" warning. */
export function hasRevokeWarning(body: unknown): boolean {
  return !!body && typeof body === 'object'
    && (body as { warning?: unknown }).warning === PREVIOUS_INVITATION_NOT_REVOKED;
}
