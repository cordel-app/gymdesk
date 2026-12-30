/**
 * #4865 — the `diagnostic` the API adds, for staff, to a cart confirmation that failed. Only codes
 * and an id are taken from it: anything of another shape is dropped, so no text of the answer can
 * reach the screen through here.
 */
export interface ConfirmationDiagnostic {
  stage: string | null;
  reason: string | null;
  requestId: string | null;
}

const CODE = /^[a-z][a-z_]{0,63}$/;
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

const matching = (value: unknown, shape: RegExp): string | null =>
  (typeof value === 'string' && shape.test(value) ? value : null);

/** `null` when the answer carries nothing to show. */
export function readConfirmationDiagnostic(err: unknown): ConfirmationDiagnostic | null {
  const raw = (err as { body?: { diagnostic?: Record<string, unknown> | null } } | null)?.body?.diagnostic;
  if (raw === null || typeof raw !== 'object') return null;
  const diagnostic = {
    stage: matching(raw.stage, CODE), reason: matching(raw.reason, CODE), requestId: matching(raw.request_id, REQUEST_ID),
  };
  return diagnostic.stage || diagnostic.reason || diagnostic.requestId ? diagnostic : null;
}
