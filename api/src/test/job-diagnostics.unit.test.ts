// #3808: how a Debug / Sandbox request and the headers a job route reads are judged.
import { describe, expect, it } from 'vitest';
import {
  JOB_GYM_SCOPE_HEADER, JOB_RUN_MODE_HEADER, boundReportRow, jobRunOptionsFromHeaders, parseManualRunOptions,
} from '../domain/jobDiagnostics';
import { SYSTEM_JOBS, manualRunRefusal } from '../domain/systemJobs';

const GYM = '0b9f6f3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

describe('job run diagnostics (#3808)', () => {
  it('no mode is the plain run, which takes no scope', () => {
    expect(parseManualRunOptions(undefined)).toEqual({ ok: true, options: { mode: null, gymId: null } });
    expect(parseManualRunOptions({})).toEqual({ ok: true, options: { mode: null, gymId: null } });
    expect(parseManualRunOptions({ gym_id: GYM })).toEqual({ ok: false, error: 'invalid_gym' });
  });

  it('a mode with or without a gym; anything else is refused, never widened', () => {
    expect(parseManualRunOptions({ mode: 'sandbox', gym_id: GYM })).toEqual({ ok: true, options: { mode: 'sandbox', gymId: GYM } });
    expect(parseManualRunOptions({ mode: 'debug' })).toEqual({ ok: true, options: { mode: 'debug', gymId: null } });
    expect(parseManualRunOptions({ mode: 'dry' })).toEqual({ ok: false, error: 'invalid_mode' });
    expect(parseManualRunOptions({ mode: 'debug', gym_id: "1' OR 1=1" })).toEqual({ ok: false, error: 'invalid_gym' });
  });

  it('a route reads a malformed header as an ordinary run', () => {
    expect(jobRunOptionsFromHeaders({})).toEqual({ mode: null, gymId: null });
    expect(jobRunOptionsFromHeaders({ [JOB_RUN_MODE_HEADER]: 'sandbox', [JOB_GYM_SCOPE_HEADER]: GYM }))
      .toEqual({ mode: 'sandbox', gymId: GYM });
    expect(jobRunOptionsFromHeaders({ [JOB_RUN_MODE_HEADER]: 'nope' })).toEqual({ mode: null, gymId: null });
    expect(jobRunOptionsFromHeaders({ [JOB_RUN_MODE_HEADER]: 'debug', [JOB_GYM_SCOPE_HEADER]: 'x y' }))
      .toEqual({ mode: null, gymId: null });
  });

  it('only a job that declares diagnostics may take a mode', () => {
    expect(SYSTEM_JOBS.filter((j) => j.diagnostics).map((j) => j.job)).toEqual(['billing_run', 'recurring_bookings', 'billing_cleanup', 'promotion_lifecycle', 'plan_allowance_renewals', 'booking_reminders', 'assignment_lifecycle', 'billing_window_maintenance', 'alerts_retention_cleanup', 'verifactu_submission', 'service_reservation_conversion', 'personal_data_retention']);
    expect(manualRunRefusal('promotion_lifecycle', true, true)).toBeNull();
    expect(manualRunRefusal('assignment_lifecycle', true, true)).toBeNull();
    expect(manualRunRefusal('billing_window_maintenance', true, true)).toBeNull();
    expect(manualRunRefusal('billing_run', true, true)).toBeNull();
    // #3808 stage 9: once every job declares diagnostics there is no job left to refuse.
    for (const j of SYSTEM_JOBS.filter((x) => !x.diagnostics)) {
      expect(manualRunRefusal(j.job, true, true)).toBe('diagnostics_not_supported');
      expect(manualRunRefusal(j.job, true, false)).toBeNull();
    }
  });

  it('bounds a row to the table and keeps blanks blank', () => {
    const r = boundReportRow({
      gym_id: null, gym_name: null, member_id: 12, member_name: '', entity_name: 'x'.repeat(300),
      entity_id: 5, related_entity_name: null, related_entity_id: null, process_status: 'failed',
      amount: 10.005, provider_status: null, provider_message: null, internal_message: 'a\n b',
    });
    expect(r.member_id).toBe('12');
    expect(r.member_name).toBeNull();
    expect(r.entity_name).toHaveLength(255);
    expect(r.amount).toBe(10.01);
    expect(r.internal_message).toBe('a b');
  });
});
