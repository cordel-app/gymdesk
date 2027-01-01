'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import {
  cardSurfaceStyle, destructiveActionColors, destructiveSoftActionColors, primaryActionColors, secondaryActionColors,
} from '@/components/ui';
import { formControlStyle } from '@/components/formChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { hasEventDateArrived } from '@/lib/gymZoneTime';
import { formatGymDate, formatGymTime, formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { listNameBadgeStyle } from '@/components/listChrome';
import { holdsPlace, isPreBooked, type BookingEntitlementState } from '@/lib/bookingEntitlement';
import { SERVICE_SELECTION_CODE, OVERRIDABLE_ACCESS_CODES, serviceOptionsFrom, type ServiceOption } from '@/lib/bookingAdd';
import { serviceInUse, type OfferedService } from '@/lib/participantSave';
import type { WaitlistMode } from '@/lib/waitlistModes';
import { AddTrialGuestButton, TrialGuestForm } from './TrialGuestForm';
import { TrialGuestChip, TrialGuestRemarks } from '@/components/TrialGuest';
import { MemberSearchInput, type MemberResult } from './MemberSearchInput';
import { ServiceParticipantsEditor } from './ServiceParticipantsEditor';

/**
 * #4576 — the participants of a Calendar Event, shared by both calendar detail
 * panels: the enrolled members (attendance, the Professional Service refund,
 * Remove), `+ Add member` (the service-first editor when the event offers
 * Professional Services, else the member search with its capacity and
 * eligibility confirmations) and the waiting list. An Activity occurrence and a
 * standalone event are the same `calendar_events` row booked through the same
 * `/bookings` endpoints, so one implementation serves both; what differs is
 * read from the event itself (its own capacity, Waitlist and service list), and
 * a standalone event inherits nothing from an Activity.
 */

export interface EventBooking {
  id: number;
  /** `null` for a Trial Guest (#4877): `member_name` is then the guest's. */
  member_id: number | null;
  member_name: string;
  member_email: string | null;
  guest_phone?: string | null;
  guest_email?: string | null;
  guest_remarks?: string | null;
  status: string;
  /** The Professional Service the booking uses; `null` when it names none. */
  professional_service_id?: number | null;
  waitlist_position: number | null;
  /** #1162 — when the booking was created (`calendar_event_bookings.booked_at`), the value the cancellation rule is decided from. */
  booked_on: string | null;
  /** #1382 — `pending` is unconfirmed and stays distinct from an explicit `absent`. */
  attendance_status: 'pending' | 'present' | 'absent';
  /** #1382 — from the ledger (#1189): a session was spent for this booking and not yet given back / already given back. */
  service_consumed: number | boolean;
  service_returned: number | boolean;
  /** #3648 stage 3 — Booked vs Pre-booked, the API's (`entitlement_state`). */
  entitlement_state?: BookingEntitlementState | null;
}
type Booking = EventBooking;

/** The event fields the section reads; both panels' rows carry them. */
export interface ParticipantsEvent {
  id: number;
  starts_at: string;
  ends_at: string;
  /** `null` when no limit applies (a standalone event with none set). */
  effective_capacity: number | string | null;
  effective_waitlist_mode: WaitlistMode | null;
}

/** The event's bookings, split into the enrolled and the waiting list, and how to reload them. */
export function useEventBookings(eventId: number | null) {
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [enrolled, setEnrolled] = useState<Booking[]>([]);
  const [waitlist, setWaitlist] = useState<Booking[]>([]);
  const reload = useCallback(async () => {
    if (eventId == null) { setEnrolled([]); setWaitlist([]); return; }
    try {
      const bookings = await apiFetch<Booking[]>(`/bookings?session_id=${eventId}`);
      setEnrolled(bookings.filter((b) => holdsPlace(b.status)));
      setWaitlist(bookings.filter((b) => b.status === 'waitlisted').sort((a, b2) => (a.waitlist_position ?? 0) - (b2.waitlist_position ?? 0)));
    } catch (err: any) {
      toast(err.message ?? 'Failed to load bookings');
    }
  }, [eventId, apiFetch, toast]);
  useEffect(() => { void reload(); }, [reload]);
  return { enrolled, waitlist, setEnrolled, reload };
}

const sectionLabel: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: '#6b7280',
  textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8,
};

// #4230: the Theme's Card Background (`cardSurfaceStyle`), never `--gd-bg`.
const cardStyle: React.CSSProperties = {
  ...cardSurfaceStyle,
  padding: '12px 14px',
};

const btnBase: React.CSSProperties = {
  padding: '7px 14px', borderRadius: 6, fontSize: 13,
  fontWeight: 600, cursor: 'pointer',
  border: '1px solid transparent',
};

/** Inline (not a modal) choice of the Professional Service a booking is charged to. */
function ServiceChoice({ options, selected, onSelect, hint }: {
  options: ServiceOption[]; selected: number | null; onSelect: (id: number | null) => void; hint: string;
}) {
  if (options.length < 2) return null;
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ color: '#374151', fontWeight: 600, marginBottom: 4 }}>{hint}</div>
      <select
        value={selected ?? ''}
        onChange={(e) => onSelect(e.target.value ? Number(e.target.value) : null)}
        aria-label={hint}
        style={{ ...formControlStyle, width: '100%' }}
      >
        <option value="">Select a Professional Service…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </div>
  );
}

function fmt(iso: string, s: GymFormatSettings) {
  return formatGymDate(iso, s);
}

function fmtTime(iso: string, s: GymFormatSettings) {
  return formatGymTime(iso, s);
}

/** #1162 §7 — `6 Oct 2026, 16:32`: the booking's creation time, in the row, never a column of the calendar. */
function fmtBookedOn(iso: string, s: GymFormatSettings) {
  return formatGymDateTime(iso, s);
}

interface Props {
  event: ParticipantsEvent;
  /** A standalone event (no Activity): an unset capacity is no limit. */
  standalone: boolean;
  bookings: ReturnType<typeof useEventBookings>;
  /** The services the event offers, each with its Booking Type (`offeredServices()`). */
  serviceOffer: OfferedService[];
  isCancelled: boolean;
  canWrite: boolean;
  /** Something the calendar shows changed (the grid's occupancy). */
  onMutated: () => void;
}

export function EventParticipantsSection({
  event, standalone, bookings, serviceOffer, isCancelled, canWrite, onMutated,
}: Props) {
  const t = useTranslations('calendar');
  const gymFormat = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const session = event;
  const { enrolled, waitlist, setEnrolled, reload } = bookings;
  const load = async () => { await reload(); onMutated(); };
  const waitlistOpen = session.effective_waitlist_mode === 'open';
  // #1382 — Remove is offered only while the event is still ahead of us. The
  // comparison is on instants, so it does not depend on any timezone.
  const hasStarted = new Date(session.starts_at).getTime() <= Date.now();
  // #4185 — Mark Present / Mark Absent only from the event's own date, in the gym's zone.
  const attendanceDateArrived = hasEventDateArrived(session.starts_at, gymFormat.time_zone);

  // Remove member flow
  const [removingBooking, setRemovingBooking] = useState<Booking | null>(null);
  const [removing, setRemoving] = useState(false);

  // Add member flow
  const [addMode, setAddMode] = useState<'none' | 'enroll' | 'waitlist'>('none');
  const [selectedMember, setSelectedMember] = useState<MemberResult | null>(null);
  const [addConfirmMsg, setAddConfirmMsg] = useState<string | null>(null);
  const [addOverCapacity, setAddOverCapacity] = useState(false);
  const [adding, setAdding] = useState(false);
  // #4877: the Trial Guest form of an event that offers no Professional Service.
  const [addingGuest, setAddingGuest] = useState(false);
  // #481: staff-override confirm for an access-hook rejection (eligibility/entitlement).
  const [accessOverrideError, setAccessOverrideError] = useState<{ code: string; message: string; services: ServiceOption[] } | null>(null);
  // #1986: the Professional Service staff pick inline when several qualify
  // (a balance on more than one) or, after the no-balance warning, which one
  // goes negative. `options` is what the API named; `selected` is the pick.
  const [serviceOptions, setServiceOptions] = useState<ServiceOption[]>([]);
  const [selectedServiceId, setSelectedServiceId] = useState<number | null>(null);
  const [overriding, setOverriding] = useState(false);

  // #1382 — per-attendee attendance and the Professional Service refund. One
  // row at a time: the busy id keeps one attendee's request from touching
  // another's controls, and the server applies each update to its own booking.
  const [attendanceBusyId, setAttendanceBusyId] = useState<number | null>(null);
  const [refundBusyId, setRefundBusyId] = useState<number | null>(null);

  // ── Remove member ──────────────────────────────────────────────────────────
  async function confirmRemove() {
    if (!removingBooking) return;
    setRemoving(true);
    try {
      await apiFetch(`/bookings/${removingBooking.id}`, { method: 'DELETE' });
      setRemovingBooking(null);
      await load();
    } catch (err: any) {
      toast(err.message ?? 'Failed to remove member');
    } finally {
      setRemoving(false);
    }
  }

  // ── Attendance (#1382) ─────────────────────────────────────────────────────
  async function setAttendance(b: Booking, status: 'present' | 'absent') {
    if (attendanceBusyId !== null) return;
    setAttendanceBusyId(b.id);
    try {
      const updated = await apiFetch<Booking>(`/bookings/${b.id}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setEnrolled((rows) => rows.map((r) => (r.id === b.id ? { ...r, ...updated } : r)));
    } catch (err: any) {
      toast(err?.message ?? t('attendance_error'));
    } finally {
      setAttendanceBusyId(null);
    }
  }

  // ── Refund Professional Services balance (#1382) ──────────────────────────
  // Eligibility is the server's (explicitly absent, a ledger row not yet
  // returned); the button is offered from the same fields. After an error the
  // list is reloaded, so a request that timed out but landed shows as refunded
  // instead of inviting a second attempt.
  async function refundBalance(b: Booking) {
    if (refundBusyId !== null) return;
    setRefundBusyId(b.id);
    try {
      const updated = await apiFetch<Booking>(`/bookings/${b.id}/refund-balance`, { method: 'POST' });
      setEnrolled((rows) => rows.map((r) => (r.id === b.id ? { ...r, ...updated } : r)));
    } catch (err: any) {
      toast(err?.message ?? t('refund_balance_error'));
      await load();
    } finally {
      setRefundBusyId(null);
    }
  }

  // ── Add member / waitlist ──────────────────────────────────────────────────
  function handleMemberSelect(mode: 'enroll' | 'waitlist', member: MemberResult) {
    if (!session) return;
    setSelectedMember(member);
    const alreadyEnrolled = enrolled.some((b) => b.member_id === member.id);
    const alreadyWaiting  = waitlist.some((b) => b.member_id === member.id);
    if (alreadyEnrolled) { setAddConfirmMsg(`${member.name} is already enrolled in this event.`); setAddOverCapacity(false); return; }
    if (alreadyWaiting)  { setAddConfirmMsg(`${member.name} is already on the waiting list.`);    setAddOverCapacity(false); return; }
    if (mode === 'enroll') {
      // #4576: a standalone event with no limit from any source has no ceiling;
      // an Activity occurrence keeps its rule.
      const over = session.effective_capacity == null ? !standalone : enrolled.length >= Number(session.effective_capacity);
      setAddOverCapacity(over);
      setAddConfirmMsg(over
        ? `Room capacity: ${session.effective_capacity}. Currently enrolled: ${enrolled.length}. Adding ${member.name} will exceed capacity.`
        : null,
      );
    } else {
      setAddOverCapacity(false);
      setAddConfirmMsg(null);
    }
  }

  async function confirmAdd() {
    if (!selectedMember || !session) return;
    setAdding(true);
    try {
      const body: Record<string, any> = { member_id: selectedMember.id, class_session_id: session.id };
      if (addMode === 'enroll' && addOverCapacity) body.force = true;
      if (addMode === 'waitlist') body.waitlist = true;
      if (selectedServiceId != null) body.professional_service_id = selectedServiceId;
      await apiFetch('/bookings', { method: 'POST', body: JSON.stringify(body) });
      setSelectedMember(null);
      setAddConfirmMsg(null);
      setAddOverCapacity(false);
      setAddMode('none');
      setServiceOptions([]);
      setSelectedServiceId(null);
      await load();
    } catch (err: any) {
      // #1986: several services have a balance — ask which, inline, and wait.
      if (err.body?.code === SERVICE_SELECTION_CODE) {
        const opts = serviceOptionsFrom(err);
        setServiceOptions(opts);
        setSelectedServiceId(null);
        if (opts.length > 0) return;
      }
      // #481: eligibility/entitlement rejections offer a staff override instead
      // of a hard failure, mirroring the existing over-capacity confirm above.
      const code = err.body?.code;
      if (code && OVERRIDABLE_ACCESS_CODES.includes(code)) {
        const services = code === 'professional_service_required' ? serviceOptionsFrom(err) : [];
        setSelectedServiceId(services.length === 1 ? services[0].id : null);
        setAccessOverrideError({ code, message: err.message ?? 'This member cannot be added to this event.', services });
      } else {
        toast(err.message ?? 'Failed to add member');
      }
    } finally {
      setAdding(false);
    }
  }

  // #481: retry the same add request with override_eligibility, after staff
  // confirms past the eligibility/entitlement warning.
  async function confirmOverrideAdd() {
    if (!selectedMember || !session) return;
    setOverriding(true);
    try {
      const body: Record<string, any> = {
        member_id: selectedMember.id, class_session_id: session.id, override_eligibility: true,
      };
      // #1986: the service whose balance goes negative (several required → staff chose).
      if (accessOverrideError?.code === 'professional_service_required' && selectedServiceId != null) {
        body.professional_service_id = selectedServiceId;
      }
      if (addMode === 'enroll' && addOverCapacity) body.force = true;
      if (addMode === 'waitlist') body.waitlist = true;
      await apiFetch('/bookings', { method: 'POST', body: JSON.stringify(body) });
      setAccessOverrideError(null);
      setServiceOptions([]);
      setSelectedServiceId(null);
      setSelectedMember(null);
      setAddConfirmMsg(null);
      setAddOverCapacity(false);
      setAddMode('none');
      await load();
    } catch (err: any) {
      toast(err.message ?? 'Failed to add member');
    } finally {
      setOverriding(false);
    }
  }


  return (
    <>
    {/* Enrolled members */}
    <div>
      <div style={sectionLabel}>Enrolled members ({enrolled.length})</div>
      {enrolled.length === 0 ? (
        <div style={{ fontSize: 13, color: '#6b7280' }}>No members enrolled.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {enrolled.map((b) => (
            <div key={b.id} style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {b.member_name}
                  {b.member_id == null && <TrialGuestChip />}
                  {/* #3648 stage 3: a place held before its credit arrived. */}
                  {isPreBooked(b) && (
                    <span data-testid={`prebooked-${b.id}`} style={{ ...listNameBadgeStyle, marginLeft: 6 }}>{t('booking_pre_booked')}</span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: '#6b7280' }}>
                  {b.member_id == null ? [b.guest_phone, b.guest_email].filter(Boolean).join(' · ') : b.member_email}
                </div>
                <TrialGuestRemarks remarks={b.guest_remarks} />
                {b.booked_on && (
                  <div style={{ fontSize: 11, color: '#6b7280' }}>Booked on: {fmtBookedOn(b.booked_on, gymFormat)}</div>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                {/* #1382 — the saved state sits beside the attendee. Unconfirmed
                    (`pending`) is a state of its own, never shown as absent. */}
                {!isCancelled && (
                  <span
                    data-testid={`attendance-${b.id}`}
                    style={{ fontSize: 11, fontWeight: 700, color: b.attendance_status === 'absent' ? '#b45309' : b.attendance_status === 'present' ? '#047857' : '#6b7280' }}
                  >
                    {attendanceBusyId === b.id
                      ? t('attendance_saving')
                      : t(`attendance_${b.attendance_status === 'pending' ? 'unconfirmed' : b.attendance_status}` as any)}
                  </span>
                )}
                {canWrite && !isCancelled && attendanceDateArrived && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    {b.attendance_status !== 'present' && (
                      <button
                        onClick={() => setAttendance(b, 'present')}
                        disabled={attendanceBusyId !== null}
                        style={{ ...btnBase, background: '#ecfdf5', color: '#047857', padding: '4px 10px', fontSize: 12, opacity: attendanceBusyId !== null ? 0.6 : 1 }}
                      >
                        {t('attendance_mark_present')}
                      </button>
                    )}
                    {b.attendance_status !== 'absent' && (
                      <button
                        onClick={() => setAttendance(b, 'absent')}
                        disabled={attendanceBusyId !== null}
                        style={{ ...btnBase, background: '#fffbeb', color: '#b45309', padding: '4px 10px', fontSize: 12, opacity: attendanceBusyId !== null ? 0.6 : 1 }}
                      >
                        {t('attendance_mark_absent')}
                      </button>
                    )}
                  </div>
                )}
                {/* #1382 §5 / #2588 — for any attendee (past or future event) whose booking
                    spent a session that has not been given back. */}
                {canWrite && !isCancelled && !!b.service_consumed && !b.service_returned && (
                  <button
                    onClick={() => refundBalance(b)}
                    disabled={refundBusyId !== null}
                    style={{ ...btnBase, ...primaryActionColors, padding: '4px 10px', fontSize: 12, opacity: refundBusyId !== null ? 0.6 : 1 }}
                  >
                    {refundBusyId === b.id ? t('refunding_balance') : t('refund_balance')}
                  </button>
                )}
                {!!b.service_returned && (
                  <span style={{ fontSize: 11, color: '#047857', fontWeight: 600 }}>{t('balance_refunded')}</span>
                )}
                {canWrite && !isCancelled && !hasStarted && (
                  <button
                    onClick={() => setRemovingBooking(b)}
                    style={{ ...btnBase, ...destructiveSoftActionColors, padding: '4px 10px', fontSize: 12 }}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {canWrite && !isCancelled && addMode !== 'enroll' && (
        <button
          onClick={() => { setAddMode('enroll'); setAddingGuest(false); setSelectedMember(null); setAddConfirmMsg(null); setAddOverCapacity(false); }}
          style={{ ...btnBase, ...primaryActionColors, marginTop: 10, width: '100%' }}
        >
          + Add member
        </button>
      )}
      {/* #4542 stage 2: an event offering Professional Services is booked the
          Members App's way — the service first, then the Members, one Save. */}
      {canWrite && !isCancelled && addMode === 'enroll' && serviceOffer.length > 0 && (
        <ServiceParticipantsEditor
          sessionId={session.id}
          services={serviceOffer}
          fixedService={serviceInUse(serviceOffer, enrolled)}
          bookedMemberIds={[...enrolled, ...waitlist].flatMap((b) => b.member_id ?? [])}
          allowGuest={!hasStarted}
          onSaved={async (keepOpen) => { if (!keepOpen) setAddMode('none'); await load(); }}
          onCancel={() => setAddMode('none')}
        />
      )}
      {canWrite && !isCancelled && addMode === 'enroll' && serviceOffer.length === 0 && addingGuest && (
        <div style={{ marginTop: 10 }}>
          <TrialGuestForm
            sessionId={session.id} serviceId={null} saveLabel={t('ps_save')}
            onSaved={async () => { setAddMode('none'); await load(); }}
            onCancel={() => setAddingGuest(false)}
          />
        </div>
      )}
      {canWrite && !isCancelled && addMode === 'enroll' && serviceOffer.length === 0 && !addingGuest && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <MemberSearchInput onSelect={(m) => handleMemberSelect('enroll', m)} disabled={adding} />
          {!hasStarted && <AddTrialGuestButton onClick={() => setAddingGuest(true)} disabled={adding} />}
          {selectedMember && (
            <div style={{ fontSize: 13 }}>
              {addConfirmMsg ? (
                <div style={{ color: addOverCapacity ? '#b45309' : '#dc2626', fontWeight: 600, marginBottom: 6 }}>
                  {addOverCapacity && '⚠ Capacity exceeded — '}
                  {addConfirmMsg}
                </div>
              ) : (
                <div style={{ color: '#374151', marginBottom: 6 }}>
                  Add <strong>{selectedMember.name}</strong> to this event?
                </div>
              )}
              <ServiceChoice
                options={serviceOptions} selected={selectedServiceId} onSelect={setSelectedServiceId}
                hint="This member has a balance on several services. Which one should be used?"
              />
              {/* Only show confirm if not a hard block (already enrolled/waitlisted) */}
              {(!addConfirmMsg || addOverCapacity) && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={confirmAdd}
                    disabled={adding || (serviceOptions.length > 1 && selectedServiceId == null)}
                    style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: adding ? 0.6 : 1 }}
                  >
                    {adding ? 'Adding…' : addOverCapacity ? 'Add anyway' : 'Confirm'}
                  </button>
                  <button
                    onClick={() => { setSelectedMember(null); setAddConfirmMsg(null); setAddOverCapacity(false); }}
                    style={{ ...btnBase, ...secondaryActionColors }}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {addConfirmMsg && !addOverCapacity && (
                <button
                  onClick={() => { setSelectedMember(null); setAddConfirmMsg(null); }}
                  style={{ ...btnBase, ...secondaryActionColors }}
                >
                  OK
                </button>
              )}
            </div>
          )}
          {!selectedMember && (
            <button
              onClick={() => setAddMode('none')}
              style={{ ...btnBase, ...secondaryActionColors }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </div>

    {/* Waiting list */}
    <div>
      <div style={sectionLabel}>Waiting list ({waitlist.length})</div>
      {waitlist.length === 0 ? (
        <div style={{ fontSize: 13, color: '#6b7280' }}>No members on waiting list.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {waitlist.map((b, i) => (
            <div key={b.id} style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{i + 1}. {b.member_name}</div>
                <div style={{ fontSize: 11, color: '#6b7280' }}>{b.member_email}</div>
              </div>
              {canWrite && !isCancelled && !hasStarted && (
                <button
                  onClick={() => setRemovingBooking(b)}
                  style={{ ...btnBase, ...destructiveSoftActionColors, padding: '4px 10px', fontSize: 12 }}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {canWrite && !isCancelled && !waitlistOpen && (
        <p style={{ fontSize: 12.5, color: '#6b7280', marginTop: 10 }}>
          The waiting list for this {standalone ? 'event' : 'activity'} is {session.effective_waitlist_mode === 'closed' ? 'closed' : 'disabled'}.
        </p>
      )}
      {canWrite && !isCancelled && waitlistOpen && addMode !== 'waitlist' && (
        <button
          onClick={() => { setAddMode('waitlist'); setSelectedMember(null); setAddConfirmMsg(null); setAddOverCapacity(false); }}
          style={{ ...btnBase, ...secondaryActionColors, marginTop: 10, width: '100%' }}
        >
          + Add to waiting list
        </button>
      )}
      {canWrite && !isCancelled && addMode === 'waitlist' && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <MemberSearchInput onSelect={(m) => handleMemberSelect('waitlist', m)} disabled={adding} />
          {selectedMember && (
            <div style={{ fontSize: 13 }}>
              {addConfirmMsg ? (
                <div style={{ color: '#dc2626', fontWeight: 600, marginBottom: 6 }}>{addConfirmMsg}</div>
              ) : (
                <div style={{ color: '#374151', marginBottom: 6 }}>
                  Add <strong>{selectedMember.name}</strong> to the waiting list?
                </div>
              )}
              <ServiceChoice
                options={serviceOptions} selected={selectedServiceId} onSelect={setSelectedServiceId}
                hint="This member has a balance on several services. Which one should be used?"
              />
              {!addConfirmMsg && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={confirmAdd}
                    disabled={adding || (serviceOptions.length > 1 && selectedServiceId == null)}
                    style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: adding ? 0.6 : 1 }}
                  >
                    {adding ? 'Adding…' : 'Add to waiting list'}
                  </button>
                  <button
                    onClick={() => { setSelectedMember(null); setAddConfirmMsg(null); }}
                    style={{ ...btnBase, ...secondaryActionColors }}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {addConfirmMsg && (
                <button
                  onClick={() => { setSelectedMember(null); setAddConfirmMsg(null); }}
                  style={{ ...btnBase, ...secondaryActionColors }}
                >
                  OK
                </button>
              )}
            </div>
          )}
          {!selectedMember && (
            <button
              onClick={() => setAddMode('none')}
              style={{ ...btnBase, ...secondaryActionColors }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </div>


    {/* Remove member confirmation overlay */}
    {removingBooking && (
      <div style={{
        position: 'fixed', inset: 0, zIndex: 9998,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <div style={{
          background: 'var(--gd-card-bg, #fff)', borderRadius: 10, padding: 24,
          width: 340, boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
        }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>{removingBooking.member_id == null ? t('guest_remove_title') : 'Remove member?'}</div>
          <div style={{ fontSize: 13, color: '#374151', marginBottom: 16 }}>
            <strong>{removingBooking.member_name}</strong> will be removed from this event.<br />
            <span style={{ color: '#6b7280' }}>
              {fmt(session.starts_at, gymFormat)} · {fmtTime(session.starts_at, gymFormat)} – {fmtTime(session.ends_at, gymFormat)}
            </span>
            {removingBooking.member_id == null && <div style={{ marginTop: 8 }}>{t('guest_remove_hint')}</div>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={confirmRemove}
              disabled={removing}
              style={{ ...btnBase, ...destructiveActionColors, flex: 1, opacity: removing ? 0.6 : 1 }}
            >
              {removing ? 'Removing…' : 'Remove'}
            </button>
            <button
              onClick={() => setRemovingBooking(null)}
              style={{ ...btnBase, ...secondaryActionColors, flex: 1 }}
            >
              {removingBooking.member_id == null ? t('guest_keep') : 'Keep member'}
            </button>
          </div>
        </div>
      </div>
    )}

    {/* #481: eligibility/entitlement override confirmation overlay */}
    {accessOverrideError && (
      <div style={{
        position: 'fixed', inset: 0, zIndex: 9998,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <div style={{
          background: 'var(--gd-card-bg, #fff)', borderRadius: 10, padding: 24,
          width: 380, boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
        }}>
          {accessOverrideError.code === 'professional_service_required' ? (
            <>
              <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8, color: '#b45309' }}>⚠ No available professional service balance</div>
              <div style={{ fontSize: 13, color: '#374151', marginBottom: 8 }}>
                This member has no available balance for any of the professional services required for this event.
                If you proceed, their balance will become negative.
              </div>
              <div style={{ fontSize: 13 }}>
                <ServiceChoice
                  options={accessOverrideError.services} selected={selectedServiceId} onSelect={setSelectedServiceId}
                  hint="Which professional service should be deducted?"
                />
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8, color: '#b45309' }}>⚠ Booking restriction</div>
              <div style={{ fontSize: 13, color: '#374151', marginBottom: 8 }}>
                {accessOverrideError.message}
              </div>
              <div style={{ fontSize: 13, color: '#374151', marginBottom: 16 }}>
                Do you want to add them anyway?
              </div>
            </>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={confirmOverrideAdd}
              disabled={overriding || (accessOverrideError.code === 'professional_service_required' && accessOverrideError.services.length > 1 && selectedServiceId == null)}
              style={{ ...btnBase, background: '#b45309', color: '#fff', flex: 1, opacity: overriding ? 0.6 : 1 }}
            >
              {overriding ? 'Adding…' : 'Add anyway'}
            </button>
            <button
              onClick={() => { setAccessOverrideError(null); setSelectedServiceId(null); }}
              disabled={overriding}
              style={{ ...btnBase, ...secondaryActionColors, flex: 1 }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
