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
 * What is logged of an error is `describeError()`'s allow-list. Context fields are ids only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { logger } from '../lib/logger';
import { describeError, type ErrorDetails } from '../domain/errorDetails';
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
const failures = new WeakMap<object, { stages: string[]; ids: ConfirmationIds }>();

export async function confirmationStage<T>(stage: string, fn: () => Promise<T>, ids: ConfirmationIds = {}): Promise<T> {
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
export function logStageRefusal(stage: string, outcome: string, ids: ConfirmationIds = {}): void {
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
    const failed = (err: unknown) => {
      const fields = { ...failureFields(err), completedStages: confirmation.stages };
      // A deliberate 4xx is an answer; anything else is a failure to look into.
      if (httpErrorStatus(err) < 500) log.warn(fields, 'Cart confirmation refused');
      else log.error(fields, 'Cart confirmation failed');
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
