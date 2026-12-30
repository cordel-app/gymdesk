/**
 * #4865 — which step of a cart confirmation (Save & Pay, activation, a recorded payment, the member's
 * Pay, a settled payment) failed, and with what original error.
 *
 *  - `confirmationStage(name, fn)` names a step. An error thrown inside it leaves as the very same
 *    object, so every `err.status` / `err.code` / `err.kind` check and every API answer is unchanged;
 *    the stages it crossed are remembered beside it.
 *  - `confirmationRoute(flow, handler)` runs a route as one confirmation: one line when it finishes
 *    (its stages and how long each took) and one line when an error leaves it.
 *  - `failureFields(err)` is what a `catch` that does not rethrow puts in its own log line.
 *
 *  - `confirmationDiagnosticOf(err)` is what the global error handler adds to a 5xx answer of such a
 *    route, for staff only: codes and the request id, never the error's own text.
 *
 * What is logged of an error is `describeError()`'s allow-list. Context fields are ids only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { logger } from '../lib/logger';
import { describeError, type ErrorDetails } from '../domain/errorDetails';
import { confirmationReason, type ConfirmationDiagnostic, type ConfirmationStage } from '../domain/confirmationDiagnostic';
import { httpErrorStatus } from '../domain/httpErrorResponse';
import { getTenantContext } from './tenantContext';

export interface ConfirmationIds {
  gymId?: string;
  productSetId?: number;
  userMembershipId?: number;
  memberId?: number;
  purchaseId?: number;
  billingEventId?: number;
  paymentRequestId?: number;
  orderId?: string;
}

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

interface Confirmation {
  log: Log;
  fields: ConfirmationIds & { flow: string; route?: string; requestId?: unknown };
  stages: Array<{ stage: string; ms: number }>;
}

const storage = new AsyncLocalStorage<Confirmation>();

/** The stages an error crossed, outermost first, and the ids they were given. */
const failures = new WeakMap<object, { stages: ConfirmationStage[]; ids: ConfirmationIds }>();

/** What staff are told about an error that left a confirmation route. */
const diagnostics = new WeakMap<object, ConfirmationDiagnostic>();

export function confirmationDiagnosticOf(err: unknown): { diagnostic?: ConfirmationDiagnostic } {
  const diagnostic = err !== null && typeof err === 'object' ? diagnostics.get(err) : undefined;
  return diagnostic ? { diagnostic } : {};
}

export async function confirmationStage<T>(stage: ConfirmationStage, fn: () => Promise<T>, ids: ConfirmationIds = {}): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    storage.getStore()?.stages.push({ stage, ms: Date.now() - started });
    return result;
  } catch (err) {
    if (err !== null && typeof err === 'object') {
      const known = failures.get(err);
      failures.set(err, { stages: [stage, ...(known?.stages ?? [])], ids: { ...ids, ...known?.ids } });
    }
    throw err;
  }
}

/** Adds ids learnt on the way (the Billing Event, the payment request) to the confirmation's log lines. */
export function noteConfirmation(ids: ConfirmationIds): void {
  const current = storage.getStore();
  if (current) Object.assign(current.fields, ids);
}

/** The failed stage, its ids and the original error, for the log line of whoever caught `err`. */
export function failureFields(
  err: unknown, secrets: ReadonlyArray<string | null | undefined> = [],
): ConfirmationIds & { flow?: string; requestId?: unknown; stage?: string; stagePath?: string; error: ErrorDetails } {
  const known = err !== null && typeof err === 'object' ? failures.get(err) : undefined;
  return {
    ...storage.getStore()?.fields,
    ...known?.ids,
    ...(known ? { stage: known.stages[known.stages.length - 1], stagePath: known.stages.join(' > ') } : {}),
    error: describeError(err, secrets),
  };
}

/** An error turned into an ordinary API answer is logged here: nothing after it sees the original. */
export function logConvertedError(err: unknown, answer: string): void {
  (storage.getStore()?.log ?? logger).warn({ ...failureFields(err), answer }, 'Cart confirmation refused');
}

/** A step that answered a refusal instead of throwing one. */
export function logStageRefusal(stage: ConfirmationStage, outcome: string, ids: ConfirmationIds = {}): void {
  const current = storage.getStore();
  (current?.log ?? logger).warn({ ...current?.fields, ...ids, stage, outcome }, 'Cart confirmation refused');
}

function idOf(value: unknown): number | undefined {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

export function confirmationRoute(
  flow: string,
  handler: (req: Request, res: Response, next: NextFunction) => unknown,
  /** What `:id` names in this route, when it has one. */
  idField?: 'productSetId' | 'userMembershipId' | 'memberId' | 'purchaseId',
): RequestHandler {
  return async (req, res, next) => {
    const log: Log = req.log ?? logger;
    const id = idField ? idOf(req.params.id ?? req.params.memberId) : undefined;
    const confirmation: Confirmation = {
      log, stages: [],
      fields: {
        flow, route: `${req.method} ${req.baseUrl}${req.route?.path ?? ''}`, requestId: req.id,
        gymId: getTenantContext(req).gymId, ...(idField && id ? { [idField]: id } : {}),
      },
    };
    // A member is told nothing about the inside of the checkout.
    const { roles, isSuperadmin } = getTenantContext(req);
    const forStaff = isSuperadmin || roles.some((role) => role !== 'member');
    const failed = (err: unknown) => {
      const fields = { ...failureFields(err), completedStages: confirmation.stages };
      // A deliberate 4xx is an answer; anything else is a failure to look into.
      if (httpErrorStatus(err) < 500) log.warn(fields, 'Cart confirmation refused');
      else {
        log.error(fields, 'Cart confirmation failed');
        if (forStaff && err !== null && typeof err === 'object') {
          const stage = failures.get(err)?.stages.at(-1) ?? null;
          diagnostics.set(err, { stage, reason: confirmationReason(err, stage), request_id: req.id == null ? null : String(req.id) });
        }
      }
    };
    await storage.run(confirmation, async () => {
      let handedOver = false;
      try {
        await handler(req, res, (err?: any) => {
          handedOver = true;
          if (err) failed(err);
          next(err);
        });
      } catch (err) {
        failed(err);
        throw err;
      }
      if (!handedOver) {
        log.info({ ...confirmation.fields, statusCode: res.statusCode, stages: confirmation.stages }, 'Cart confirmation finished');
      }
    });
  };
}
