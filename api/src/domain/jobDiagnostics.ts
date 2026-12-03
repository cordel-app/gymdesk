/**
 * #3808: Debug and Sandbox manual runs of a system job.
 *
 * A diagnostic run is the job's own route, started from Cordel → Jobs, told two more
 * things than a plain manual run: its **mode** and its **gym scope**.
 *
 * - `debug`   runs the job for real — the same writes a scheduled run makes — and records
 *             one report row per entity it evaluated.
 * - `sandbox` runs the job's selection and decisions and records the same rows, but writes
 *             no business data and calls nothing external: a job takes its Sandbox path,
 *             never a rolled-back copy of its real one.
 *
 * The gym scope (one gym, or `null` for all) narrows what the job *selects*; it is never a
 * filter applied to the report afterwards.
 *
 * This module is pure: the closed sets, the headers the in-process trigger sends, how a
 * request's options are judged and the row shape. `infra/job-run-log.ts` writes the rows.
 */

export const JOB_RUN_MODES = ['debug', 'sandbox'] as const;
export type JobRunMode = (typeof JOB_RUN_MODES)[number];

export const JOB_REPORT_PROCESS_STATUSES = ['processed', 'skipped', 'failed'] as const;
export type JobReportProcessStatus = (typeof JOB_REPORT_PROCESS_STATUSES)[number];

/**
 * The headers `callJobRoute()` sets on a diagnostic start. The admin relay forwards only
 * `x-internal-secret`, `content-type` and `x-forwarded-for` (#1086), so the scheduler can
 * never send them and a scheduled run stays an ordinary one.
 */
export const JOB_RUN_MODE_HEADER = 'x-job-run-mode';
export const JOB_GYM_SCOPE_HEADER = 'x-job-gym-scope';

/** What a job route was asked to do: an ordinary run, or a diagnostic one and its scope. */
export interface JobRunOptions {
  mode: JobRunMode | null;
  /** The gym the run is limited to; `null` = all gyms. Always `null` for an ordinary run. */
  gymId: string | null;
}

export const ORDINARY_RUN: JobRunOptions = { mode: null, gymId: null };

function one(value: unknown): string | null {
  if (Array.isArray(value)) value = value[0];
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

/** A gym id as stored (`CHAR(36)` UUID); anything else is not one. */
const GYM_ID = /^[0-9a-fA-F-]{1,36}$/;

export type ManualRunOptionsResult =
  | { ok: true; options: JobRunOptions }
  | { ok: false; error: 'invalid_mode' | 'invalid_gym' };

/**
 * The body of `POST /platform/job-runs/jobs/:job/run`: `{ mode?, gym_id? }`. No mode is
 * the plain manual run (#3471), which takes no scope; an unknown mode or a gym id that is
 * not one is refused rather than widened to "all gyms".
 */
export function parseManualRunOptions(body: unknown): ManualRunOptionsResult {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const mode = one(b.mode);
  const gym = one(b.gym_id);
  if (mode === null) {
    return gym === null ? { ok: true, options: ORDINARY_RUN } : { ok: false, error: 'invalid_gym' };
  }
  if (!(JOB_RUN_MODES as readonly string[]).includes(mode)) return { ok: false, error: 'invalid_mode' };
  if (gym !== null && !GYM_ID.test(gym)) return { ok: false, error: 'invalid_gym' };
  return { ok: true, options: { mode: mode as JobRunMode, gymId: gym } };
}

/**
 * The options a job route reads off its own request. Only the in-process trigger sets these
 * headers; a malformed value reads as an ordinary run rather than an unscoped diagnostic one.
 */
export function jobRunOptionsFromHeaders(headers: Record<string, unknown>): JobRunOptions {
  const mode = one(headers[JOB_RUN_MODE_HEADER]);
  if (mode === null || !(JOB_RUN_MODES as readonly string[]).includes(mode)) return ORDINARY_RUN;
  const gym = one(headers[JOB_GYM_SCOPE_HEADER]);
  if (gym !== null && !GYM_ID.test(gym)) return ORDINARY_RUN;
  return { mode: mode as JobRunMode, gymId: gym };
}

/** One entity a diagnostic run evaluated. A field that does not apply is `null`, never a guess. */
export interface JobReportRow {
  gym_id: string | null;
  gym_name: string | null;
  member_id: string | number | null;
  member_name: string | null;
  entity_name: string | null;
  entity_id: string | number | null;
  related_entity_name: string | null;
  related_entity_id: string | number | null;
  process_status: JobReportProcessStatus;
  amount: number | null;
  provider_status: string | null;
  provider_message: string | null;
  internal_message: string | null;
}

const TEXT_MAX = { name: 255, id: 64, status: 64, message: 500 } as const;

function text(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s.slice(0, max);
}

/** Bounds every column to what the table stores, so one long message never loses a row. */
export function boundReportRow(row: JobReportRow): JobReportRow {
  const amount = typeof row.amount === 'number' && Number.isFinite(row.amount)
    ? Math.round(row.amount * 100) / 100
    : null;
  return {
    gym_id: text(row.gym_id, 36),
    gym_name: text(row.gym_name, TEXT_MAX.name),
    member_id: text(row.member_id, TEXT_MAX.id),
    member_name: text(row.member_name, TEXT_MAX.name),
    entity_name: text(row.entity_name, TEXT_MAX.name),
    entity_id: text(row.entity_id, TEXT_MAX.id),
    related_entity_name: text(row.related_entity_name, TEXT_MAX.name),
    related_entity_id: text(row.related_entity_id, TEXT_MAX.id),
    process_status: row.process_status,
    amount,
    provider_status: text(row.provider_status, TEXT_MAX.status),
    provider_message: text(row.provider_message, TEXT_MAX.message),
    internal_message: text(row.internal_message, TEXT_MAX.message),
  };
}

/**
 * What a job's Amount column counts, so the workbook can format it: euros for a financial
 * job, a plain count for one that creates things, `null` for a job with no meaningful
 * number (the column is then blank on every row).
 */
export type JobReportAmountKind = 'eur' | 'count' | null;
