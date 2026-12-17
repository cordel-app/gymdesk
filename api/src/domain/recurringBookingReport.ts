/**
 * #3808 stage 5: the per-entity report of a Recurring Bookings Debug / Sandbox run.
 *
 * Pure: it turns one Member's pass (the slots `bookSelectedSlots()` booked, or the plan a
 * Sandbox would have handed it) into report rows. The entity is one date of one stored weekly
 * slot — the occurrence the run booked or passed over — so the report lists every date the run
 * evaluated, not only the bookings it made. Gym and Member are the caller's to add.
 */
import type { JobReportProcessStatus } from './jobDiagnostics';
import { RECURRING_BOOKING_HORIZON_DAYS, isWithinBookingHorizon } from './prebooking';
import {
  planSlotBookings,
  skipNotificationKey,
  slotIdentityKey,
  type SkipNotification,
  type SlotBookingPlan,
  type SlotRunReport,
  type WeeklySlotDay,
  type SlotIdentity,
} from './personalTrainingSlots';

/** The fields of a report row this module decides (Gym and Member are added by the caller). */
export interface RecurringBookingReportRow {
  entity_name: string | null;
  entity_id: number | null;
  related_entity_name: string | null;
  related_entity_id: number | null;
  process_status: JobReportProcessStatus;
  /** Bookings created (1) on a Processed row; blank otherwise. */
  amount: number | null;
  internal_message: string;
}

const SKIP_WORDING: Record<string, string> = {
  already_booked: 'the member already holds this date',
  full: 'the session is full',
  not_scheduled: 'the session is not scheduled (cancelled)',
  no_occurrence: 'no session is scheduled on this date',
};

/**
 * The slot report a Sandbox pass stands for: the run's own plan (`planSlotBookings()`), with
 * every date the plan would hand to the booking path reported as booked and every date it passes
 * over reported with the projection's reason. Nothing is written to obtain it. With
 * `horizonEnd` (`bookingHorizonEndDate()`), a date past the booking horizon is reported as the
 * Pre-booking the booking path would store there (#4568), never as a booked unit.
 */
export function plannedSlotRun(days: WeeklySlotDay[], selections: SlotIdentity[], horizonEnd?: string): SlotRunReport[] {
  return planSlotBookings(days, selections).map((plan: SlotBookingPlan) => ({
    selection: plan.selection,
    slot: plan.slot,
    results: [
      ...plan.skip.map((s) => ({
        date: s.date, calendar_event_id: s.calendar_event_id, outcome: 'skipped' as const, reason: s.reason,
      })),
      ...plan.book.map((b) => ({
        date: b.date, calendar_event_id: b.calendar_event_id, outcome: 'booked' as const,
        ...(horizonEnd !== undefined && !isWithinBookingHorizon(b.date, horizonEnd) ? { prebooked: true } : {}),
      })),
    ].sort((a, b) => a.date.localeCompare(b.date)),
  }));
}

/**
 * One row per evaluated date of each slot, plus one Skipped row for a stored slot the grid no
 * longer offers (§5: nothing new is booked for it). `alerts` are the skip alerts the pass wrote
 * (Debug) or would write (Sandbox); a skipped date that carries one says so.
 */
export function recurringBookingReportRows(
  slots: SlotRunReport[],
  alerts: SkipNotification[],
  sandbox: boolean,
): RecurringBookingReportRow[] {
  const alerted = new Set(alerts.map((a) => skipNotificationKey(a.slot_key, a.date)));
  const rows: RecurringBookingReportRow[] = [];
  for (const report of slots) {
    const sel = report.selection;
    const label = `${sel.start_time}-${sel.end_time}`;
    if (!report.slot) {
      rows.push({
        entity_name: null,
        entity_id: null,
        related_entity_name: null,
        related_entity_id: sel.professional_service_id,
        process_status: 'skipped',
        amount: null,
        internal_message: `Weekly slot (ISO weekday ${sel.weekday}, ${label}) is no longer offered to the member: nothing booked`,
      });
      continue;
    }
    for (const r of report.results) {
      const base = {
        entity_name: `${report.slot.activity_type_name} ${r.date} ${label}`,
        entity_id: r.calendar_event_id,
        related_entity_name: report.slot.professional_service_name,
        related_entity_id: sel.professional_service_id,
      };
      if (r.outcome === 'booked') {
        const message = sandbox
          ? (r.prebooked
            ? `Would pre-book: the date is past the ${RECURRING_BOOKING_HORIZON_DAYS}-day booking horizon, so no unit is reserved (the booking path re-checks capacity and eligibility when it books)`
            : 'Would book: the date is available (the booking path re-checks capacity and balance when it books)')
          : `${r.prebooked ? 'Pre-booked: no unit reserved until one can be confirmed inside the booking horizon' : 'Booked'}${r.booking_id ? ` (booking ${r.booking_id})` : ''}`;
        rows.push({ ...base, process_status: 'processed', amount: 1, internal_message: message });
      } else if (r.outcome === 'skipped') {
        const why = SKIP_WORDING[r.reason ?? ''] ?? r.reason ?? 'not bookable';
        const alert = alerted.has(skipNotificationKey(slotIdentityKey(sel), r.date))
          ? `; ${sandbox ? 'would alert' : 'alerted'} the member`
          : '';
        rows.push({ ...base, process_status: 'skipped', amount: null, internal_message: `Skipped: ${why}${alert}` });
      } else {
        rows.push({ ...base, process_status: 'failed', amount: null, internal_message: `Failed: ${r.reason ?? 'booking_failed'}` });
      }
    }
  }
  return rows;
}
